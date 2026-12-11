// Twitter Video Filter - Hides video posts on the home timeline

(function() {
  'use strict';

  // Selectors for identifying video content within tweets
  const VIDEO_SELECTORS = [
    'video',
    '[data-testid="videoPlayer"]',
    '[data-testid="videoComponent"]',
    '[data-testid="playButton"]',
    '[aria-label*="Embedded video"]',
    '[role="group"][aria-label="Video"]',
    '[data-testid="card.wrapper"] video',
    '[data-testid="tweetPhoto"] video'
  ];

  // Selector for tweet articles
  // X's newer timeline uses role=article and virtualized list items instead
  // of the old test IDs. Inner/quoted <article> elements are not timeline posts.
  const TWEET_SELECTOR = ':is(article[data-testid="tweet"], [role="article"])';
  const CELL_SELECTOR = ':is([data-testid="cellInnerDiv"], li[data-index])';
  const FILTERED_CLASS = 'twitter-video-filter-hidden';
  const ROUTE_ATTR = 'data-twitter-video-filter-route';
  const HOME_ROUTE = 'home';
  const DISABLED_ROUTE = 'off';
  const STYLE_ID = 'twitter-video-filter-styles';

  const VIDEO_SELECTOR_LIST = VIDEO_SELECTORS.join(',');

  let lastPath = window.location.pathname;
  let scrollTimeout;
  let observer;
  let homePosition;
  let restoreFrame;
  let restoreUntil = 0;
  let restoring = false;

  /**
   * Install route-scoped CSS before tweets render to reduce visible reflow.
   */
  function installFilterStyles() {
    if (document.getElementById(STYLE_ID)) return;

    const style = document.createElement('style');
    style.id = STYLE_ID;

    // Keep a measurable row for X's virtualizer. Zero-height/display:none rows
    // can leave its cached offsets inconsistent after back navigation.
    style.textContent = `
html[${ROUTE_ATTR}="${HOME_ROUTE}"] .${FILTERED_CLASS}:not([role="dialog"] *) {
  height: 1px !important;
  min-height: 1px !important;
  overflow: hidden !important;
  visibility: hidden !important;
  pointer-events: none !important;
}
`;

    (document.head || document.documentElement).appendChild(style);
  }

  /**
   * Check if we're on the home timeline.
   */
  function isHomeTimeline() {
    return /^\/home\/?$/.test(window.location.pathname);
  }

  /**
   * Keep CSS and filtering scoped to the current route.
   */
  function syncRouteState() {
    lastPath = window.location.pathname;

    const routeState = isHomeTimeline() ? HOME_ROUTE : DISABLED_ROUTE;

    if (document.documentElement.getAttribute(ROUTE_ATTR) !== routeState) {
      document.documentElement.setAttribute(ROUTE_ATTR, routeState);
    }

    if (routeState === HOME_ROUTE) {
      filterVideoPosts();
    } else {
      cancelRestoration();
      clearFilteredTweets();
    }
  }

  /**
   * Check if an element contains video content
   */
  function containsVideo(element) {
    return !!element.querySelector(VIDEO_SELECTOR_LIST);
  }

  /**
   * Find the timeline cell that owns a tweet.
   */
  function getTweetContainer(tweet) {
    return tweet.closest(CELL_SELECTOR) || tweet;
  }

  /**
   * Undo hidden state from this version and stale inline styles from older versions.
   */
  function clearTweetHiddenState(tweet) {
    const elementToShow = getTweetContainer(tweet);

    elementToShow.classList.remove(FILTERED_CLASS);

    if (tweet.dataset.videoFiltered === 'true') {
      elementToShow.style.removeProperty('display');
      tweet.style.removeProperty('display');
    }

    delete tweet.dataset.videoFiltered;
  }

  /**
   * Mark a tweet as filtered. CSS only hides it on the home timeline.
   */
  function hideTweet(tweet) {
    const elementToHide = getTweetContainer(tweet);
    if (elementToHide.classList.contains(FILTERED_CLASS)) return;

    elementToHide.classList.add(FILTERED_CLASS);
    tweet.dataset.videoFiltered = 'true';
    console.log('[Twitter Video Filter] Blocked a video post');
  }

  /**
   * Remove a stale filtered mark from a tweet/container.
   */
  function showTweet(tweet) {
    clearTweetHiddenState(tweet);
  }

  function clearFilteredTweets() {
    document.querySelectorAll(`${TWEET_SELECTOR}[data-video-filtered]`)
      .forEach(clearTweetHiddenState);
    document.querySelectorAll(`.${FILTERED_CLASS}`)
      .forEach(element => element.classList.remove(FILTERED_CLASS));
  }

  /**
   * Classify and hide/show one tweet.
   */
  function processTweet(tweet) {
    if (!tweet.closest('[role="dialog"]') && containsVideo(tweet)) {
      hideTweet(tweet);
    } else {
      showTweet(tweet);
    }
  }

  /**
   * Process all tweets on the page.
   */
  function filterVideoPosts() {
    if (!isHomeTimeline()) return;
    document.querySelectorAll(`.${FILTERED_CLASS}`).forEach(element => {
      if (!element.matches(TWEET_SELECTOR) && !element.querySelector(TWEET_SELECTOR)) {
        element.classList.remove(FILTERED_CLASS);
      }
    });
    document.querySelectorAll(TWEET_SELECTOR).forEach(processTweet);
  }

  /**
   * Detect SPA route changes, including browser/site back navigation.
   */
  function checkRouteChange() {
    if (window.location.pathname === lastPath) return;

    syncRouteState();
  }

  /**
   * Set up MutationObserver to handle dynamically loaded content
   */
  function setupObserver() {
    if (observer) return observer;

    observer = new MutationObserver(() => {
      checkRouteChange();

      if (!isHomeTimeline()) {
        clearFilteredTweets();
        return;
      }

      // X only mounts a small window of rows. Reconcile that window in one
      // batch, including removed media and reused/emptied cells.
      filterVideoPosts();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-testid', 'aria-label', 'href', 'role']
    });

    return observer;
  }

  function setupScrollListener() {
    window.addEventListener('scroll', () => {
      if (!isHomeTimeline()) return;
      if (!restoring) rememberPosition();

      clearTimeout(scrollTimeout);
      scrollTimeout = setTimeout(filterVideoPosts, 100);
    }, { passive: true });
  }

  function tweetKey(tweet) {
    // The timestamp belongs to the outer tweet, unlike quoted status links.
    return (tweet.querySelector('a[id$="-time"][href*="/status/"]') ||
      tweet.querySelector('time')?.closest('a'))?.getAttribute('href');
  }

  function rememberPosition() {
    if (!isHomeTimeline() || restoring) return;
    const tweet = [...document.querySelectorAll(TWEET_SELECTOR)].find(element => {
      const rect = element.getBoundingClientRect();
      return !getTweetContainer(element).classList.contains(FILTERED_CLASS) &&
        !element.closest('[role="dialog"]') && rect.height > 1 &&
        rect.bottom > 100 && rect.top < window.innerHeight && tweetKey(element);
    });
    if (tweet) homePosition = {
      key: tweetKey(tweet), top: tweet.getBoundingClientRect().top,
      y: window.scrollY, entry: window.navigation?.currentEntry?.key
    };
  }

  function cancelRestoration() {
    cancelAnimationFrame(restoreFrame);
    restoring = false;
  }

  function restorePosition() {
    cancelAnimationFrame(restoreFrame);
    if (!restoring || !homePosition || !isHomeTimeline()) return;
    if (performance.now() >= restoreUntil) {
      cancelRestoration();
      return;
    }
    filterVideoPosts();
    const tweet = [...document.querySelectorAll(TWEET_SELECTOR)].find(element =>
      tweetKey(element) === homePosition.key &&
      !getTweetContainer(element).classList.contains(FILTERED_CLASS));
    const rect = tweet?.getBoundingClientRect();
    // X can remount the timeline asynchronously. Seed its virtualizer with the
    // old position, then follow the actual tweet while row heights settle.
    const y = rect?.height > 1
      ? window.scrollY + rect.top - homePosition.top : homePosition.y;
    if (Math.abs(window.scrollY - y) > 1) window.scrollTo({ top: y, behavior: 'instant' });
    restoreFrame = requestAnimationFrame(restorePosition);
  }

  function handleReturn() {
    syncRouteState();
    if (!isHomeTimeline() || !homePosition) return;
    const entry = window.navigation?.currentEntry?.key;
    if (entry && homePosition.entry && entry !== homePosition.entry) return;
    restoring = true;
    restoreUntil = performance.now() + 2000;
    restorePosition();
  }

  function setupNavigationListeners() {
    window.addEventListener('popstate', handleReturn);
    window.addEventListener('hashchange', syncRouteState);
    document.addEventListener('click', rememberPosition, true);
    // Never fight a user who starts scrolling during restoration.
    for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
      window.addEventListener(type, cancelRestoration, { passive: true });
    }

    if ('navigation' in window) {
      window.navigation.addEventListener('navigate', rememberPosition);
      window.navigation.addEventListener('currententrychange', event => {
        if (event.navigationType === 'traverse') handleReturn();
        else syncRouteState();
      });
      window.navigation.addEventListener('navigatesuccess', syncRouteState);
    }
  }

  function startWhenBodyExists() {
    if (!document.body) {
      requestAnimationFrame(startWhenBodyExists);
      return;
    }

    syncRouteState();
    setupObserver();
    setupScrollListener();
    setupNavigationListeners();
  }

  installFilterStyles();
  syncRouteState();
  startWhenBodyExists();
  setInterval(checkRouteChange, 250);

  console.log('[Twitter Video Filter] Extension loaded');
})();
