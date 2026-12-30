import { band, PULL_HOLD, PULL_THRESHOLD as THRESHOLD } from './page-pull-motion'
import { createPullSurface } from './page-pull-surface'
import {
  begin,
  isTouchEvent,
  pullsDown,
  startTouch,
  track,
  type PullTouch
} from './page-pull-touch'

// Pull-to-refresh for a page list. react-native-web's RefreshControl is a plain View, so the
// page draws the pull itself: the list follows the finger past its top on the edge rubber band,
// a release past the line refreshes, and the spinner holds a band open until `refreshing` ends.

// Under this the direction is still noise; browsers start their own scroll about here.
const DECIDE_SLOP = 8
// A finger that stopped this long before lifting releases at rest.
const RELEASE_IDLE_MS = 100
// How long a held spinner waits for the handler's `refreshing` before letting go.
const REFRESHING_GRACE_MS = 100
const TARGET_EVENTS = ['touchmove', 'touchend', 'touchcancel'] as const

export type PullToRefreshParts = {
  root: HTMLElement
  indicator: HTMLElement
  glyph: HTMLElement
}

export type PullToRefreshProps = {
  refreshing: () => boolean
  enabled: () => boolean
  onRefresh: () => void
}

export function attachPullToRefresh(
  { root, indicator, glyph }: PullToRefreshParts,
  props: PullToRefreshProps
): { sync: () => void; detach: () => void } {
  // RNW's ScrollView hands its scroller to the control as the first child.
  const scroller = root.firstElementChild instanceof HTMLElement ? root.firstElementChild : root
  const surface = createPullSurface(scroller, indicator, glyph)
  // The box wears the scroller's style, overflow auto included, and the list slides inside it. clip,
  // not hidden: a hidden box still scrolls for focus, which would shift the open band.
  root.style.overflow = 'clip'
  let awaiting = 0
  let touch: PullTouch | null = null
  let blocking = false
  // The target's own listeners and root's both see an event that still bubbles; handle it once.
  let handled: Event | null = null
  let wasRefreshing = false

  const atTop = () => scroller.scrollTop < 1
  const once = (event: Event) => {
    const fresh = handled !== event
    handled = event
    return fresh
  }

  function letGo(): void {
    surface.unhold()
    if (touch?.claimed !== true) {
      surface.settle(0, 0)
    }
  }

  function forget(ended: PullTouch): void {
    for (const type of TARGET_EVENTS) {
      ended.target?.removeEventListener(type, onTargetTouch)
    }
  }

  function release(commit: boolean, time: number): void {
    const ended = touch
    touch = null
    if (ended === null || !ended.claimed) {
      return
    }
    forget(ended)
    const speed = time - ended.lastTime > RELEASE_IDLE_MS ? 0 : ended.velocity
    if (surface.held() || props.refreshing()) {
      // Pushed back into the list, it keeps refreshing with the band closed and the spinner still.
      if (atTop()) {
        surface.hold()
      } else {
        surface.unhold()
      }
      surface.settle(atTop() ? PULL_HOLD : 0, speed)
    } else if (commit && surface.offset() >= THRESHOLD && props.enabled()) {
      surface.hold()
      surface.settle(PULL_HOLD, speed)
      // As React Native does: the control follows `refreshing` once the handler's render lands.
      awaiting = window.setTimeout(() => {
        awaiting = 0
        if (!props.refreshing()) {
          letGo()
        }
      }, REFRESHING_GRACE_MS)
      props.onRefresh()
    } else {
      surface.settle(0, speed)
    }
    syncBlocking()
  }

  function onTouchStart(event: TouchEvent): void {
    // A touch whose end never reached us (its element left the page) ends here.
    release(false, event.timeStamp)
    // A scroll that reaches the top mid-touch stays a scroll; only a touch that starts there can pull.
    if (event.touches.length !== 1 || !atTop()) {
      return
    }
    touch = startTouch(event)
  }

  function claim(current: PullTouch, y: number): void {
    surface.stopMotions()
    begin(current, y, surface.offset(), Math.max(scroller.clientHeight, PULL_HOLD * 4))
    // Root already hears the touch through its own listeners.
    if (current.target !== root) {
      for (const type of TARGET_EVENTS) {
        current.target?.addEventListener(type, onTargetTouch, { passive: false })
      }
    }
    // A browser scroll would end the press under the finger; this pull stops that scroll, so
    // tell react-native-web's responder system (it listens on document) that one began.
    document.dispatchEvent(new Event('scroll'))
  }

  function onTouchMove(event: TouchEvent): void {
    const current = touch
    if (current === null || !once(event)) {
      return
    }
    if (event.touches.length !== 1) {
      release(false, event.timeStamp)
      return
    }
    const point = event.touches[0]
    if (!current.claimed) {
      const dx = point.clientX - current.x0
      const dy = point.clientY - current.y0
      if (Math.abs(dx) < DECIDE_SLOP && Math.abs(dy) < DECIDE_SLOP) {
        return
      }
      if (!props.enabled() || !pullsDown(event, dx, dy, scroller, root)) {
        touch = null
        return
      }
      claim(current, point.clientY)
    }
    event.preventDefault()
    const raw = current.base + point.clientY - current.y0
    // Pushed back past where it started: the list scrolls, as a native pull hands over.
    if (raw < 0 || current.scrolled) {
      scroller.scrollTop = Math.max(0, -raw)
      current.scrolled = raw < 0
    }
    surface.paint(raw > 0 ? band(raw, current.extent) : 0)
    track(current, surface.offset(), event.timeStamp, surface.held() || props.refreshing())
  }

  function onTouchEnd(event: TouchEvent): void {
    if (!once(event)) {
      return
    }
    // A pull is not a tap on the row it started on.
    if (touch?.claimed === true && event.cancelable) {
      event.preventDefault()
    }
    release(true, event.timeStamp)
  }

  function onTouchCancel(event: TouchEvent): void {
    if (once(event)) {
      release(false, event.timeStamp)
    }
  }

  function onTargetTouch(event: Event): void {
    if (!isTouchEvent(event)) {
      return
    }
    const handle =
      event.type === 'touchmove'
        ? onTouchMove
        : event.type === 'touchend'
          ? onTouchEnd
          : onTouchCancel
    handle(event)
  }

  // Only a list at its top holds a blocking touchmove listener, so scrolling anywhere below it
  // never waits on the page's thread.
  function syncBlocking(): void {
    const want = atTop() || touch?.claimed === true
    if (want !== blocking) {
      blocking = want
      if (want) {
        root.addEventListener('touchmove', onTouchMove, { passive: false })
      } else {
        root.removeEventListener('touchmove', onTouchMove)
      }
    }
  }

  function onScroll(event: Event): void {
    if (event.target !== scroller) {
      return
    }
    syncBlocking()
    // Scrolled away under a held band: it closes, and the spinner stops where no one sees it; the refresh carries on.
    if (touch?.claimed !== true && !atTop() && surface.offset() > 0) {
      surface.unhold()
      surface.settle(0, 0)
    }
  }

  function sync(): void {
    const refreshing = props.refreshing()
    // Only the start of a refresh opens the band, never a later render after it was scrolled away.
    const started = refreshing && !wasRefreshing
    wasRefreshing = refreshing
    // Re-held on each render, so a held spinner follows Reduce Motion, grace period included.
    if (surface.held() && (refreshing || awaiting !== 0)) {
      surface.hold()
    }
    if (awaiting !== 0) {
      return
    }
    // A hidden pane reads scrollTop 0 wherever it is, so only a list on screen at its top shows the spinner.
    if (
      started &&
      !surface.held() &&
      touch?.claimed !== true &&
      atTop() &&
      scroller.clientHeight > 0
    ) {
      surface.hold()
      surface.settle(PULL_HOLD, 0)
    } else if (!refreshing && surface.held()) {
      letGo()
    }
  }

  root.addEventListener('touchstart', onTouchStart, { passive: true })
  root.addEventListener('touchend', onTouchEnd, { passive: false })
  root.addEventListener('touchcancel', onTouchCancel, { passive: true })
  root.addEventListener('scroll', onScroll, { capture: true, passive: true })
  syncBlocking()
  sync()

  return {
    sync,
    detach: () => {
      window.clearTimeout(awaiting)
      if (touch !== null) {
        forget(touch)
      }
      root.removeEventListener('touchstart', onTouchStart)
      root.removeEventListener('touchend', onTouchEnd)
      root.removeEventListener('touchcancel', onTouchCancel)
      root.removeEventListener('scroll', onScroll, { capture: true })
      root.removeEventListener('touchmove', onTouchMove)
      surface.dispose()
    }
  }
}
