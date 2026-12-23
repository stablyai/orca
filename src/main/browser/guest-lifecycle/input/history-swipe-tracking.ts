import { systemPreferences } from 'electron'
import {
  HISTORY_SWIPE_AVAILABILITY_CHANNEL,
  HISTORY_SWIPE_GESTURE_CHANNEL,
  HISTORY_SWIPE_LOCK_CHANNEL,
  HISTORY_SWIPE_WHEEL_CHANNEL,
  HistorySwipeGesture,
  readHistorySwipeAvailability,
  readHistorySwipeWheel,
  type HistorySwipeAvailability,
  type HistorySwipeDirection,
  type HistorySwipeIndicatorState,
  type HistorySwipeUpdate
} from '../../../../shared/history-swipe/history-swipe-gesture'
import { onMacTrackpadPhase } from './macos-trackpad-lift'

const appHistoryAvailability = new WeakMap<Electron.WebContents, HistorySwipeAvailability>()

function canPageGo(guest: Electron.WebContents, direction: HistorySwipeDirection): boolean {
  if (guest.isDestroyed()) {
    return false
  }
  const history = guest.navigationHistory
  return direction === 'back' ? history.canGoBack() : history.canGoForward()
}

export function canAppHistorySwipe(
  renderer: Electron.WebContents | null | undefined,
  direction: HistorySwipeDirection
): boolean {
  const availability = renderer ? appHistoryAvailability.get(renderer) : undefined
  if (!availability) {
    return true
  }
  return availability[direction]
}

export function canHistorySwipeNavigate(
  renderer: Electron.WebContents | null | undefined,
  direction: HistorySwipeDirection,
  page?: { guest: Electron.WebContents; browserPageId: string }
): boolean {
  // Why: without a live renderer nothing can show the arrow or navigate, so don't freeze scrolling.
  if (!renderer || renderer.isDestroyed()) {
    return false
  }
  if (page) {
    if (page.guest.isDestroyed()) {
      return false
    }
    if (canPageGo(page.guest, direction)) {
      return true
    }
  }
  return canAppHistorySwipe(renderer, direction)
}

/** Tracks each window renderer's app-history availability so unavailable swipes don't freeze scrolling. */
export function trackAppHistorySwipeAvailability(host: Electron.WebContents): () => void {
  if (process.platform !== 'darwin') {
    return () => {}
  }
  const onMessage = (event: Electron.IpcMainEvent, channel: string, ...args: unknown[]): void => {
    if (
      channel !== HISTORY_SWIPE_AVAILABILITY_CHANNEL ||
      host.isDestroyed() ||
      !host.mainFrame ||
      event.senderFrame !== host.mainFrame
    ) {
      return
    }
    const availability = readHistorySwipeAvailability(args[0])
    if (availability) {
      appHistoryAvailability.set(host, availability)
    }
  }
  const onNavigation = (
    details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
  ): void => {
    if (details.isMainFrame && !details.isSameDocument) {
      appHistoryAvailability.delete(host)
    }
  }
  host.on('ipc-message', onMessage)
  host.on('did-start-navigation', onNavigation)
  return () => {
    appHistoryAvailability.delete(host)
    if (!host.isDestroyed()) {
      host.off('ipc-message', onMessage)
      host.off('did-start-navigation', onNavigation)
    }
  }
}

/** The one routing for every swipe source: a page's own history when available, else workspace history. */
export function sendHistoryNavigation(
  renderer: Electron.WebContents | null | undefined,
  direction: HistorySwipeDirection,
  page?: { guest: Electron.WebContents; browserPageId: string }
): void {
  if (!renderer || renderer.isDestroyed()) {
    return
  }
  if (page) {
    if (page.guest.isDestroyed()) {
      return
    }
    if (canPageGo(page.guest, direction)) {
      renderer.send('ui:browserHistoryNavigate', { browserPageId: page.browserPageId, direction })
      return
    }
  }
  if (!page) {
    renderer.send('ui:worktreeHistoryNavigate', direction, 'swipe')
    return
  }
  renderer.send('ui:worktreeHistoryNavigate', direction)
}

/** Shows the swipe indicator in the window that owns the swipe, and navigates on commit. */
export function routeHistorySwipe(
  renderer: Electron.WebContents | null | undefined,
  update: HistorySwipeUpdate,
  page?: { guest: Electron.WebContents; browserPageId: string }
): void {
  if (!renderer || renderer.isDestroyed()) {
    return
  }
  if (page && page.guest.isDestroyed()) {
    renderer.send('ui:historySwipe', null)
    return
  }
  let indicator: HistorySwipeIndicatorState | null = null
  // Why: when the page has no history in this direction, fall through to Orca's app history (browserPageId: null).
  if (update.kind === 'progress') {
    const browserPageId =
      page && canPageGo(page.guest, update.direction) ? page.browserPageId : null
    indicator = {
      direction: update.direction,
      progress: update.progress,
      browserPageId
    }
  }
  renderer.send('ui:historySwipe', indicator)
  if (update.kind === 'commit') {
    sendHistoryNavigation(renderer, update.direction, page)
  }
}

/**
 * macOS two-finger history swipe: main sees the native gesture bounds, the frame's preload reports
 * wheel samples (and whether a scroller owns them), and one recognizer commits at most one step.
 */
export function trackHistorySwipe({
  contents,
  isSuppressed,
  canNavigate = () => true,
  onUpdate
}: {
  contents: Electron.WebContents
  isSuppressed: () => boolean
  canNavigate?: (direction: HistorySwipeDirection) => boolean
  onUpdate: (update: HistorySwipeUpdate) => void
}): () => void {
  if (process.platform !== 'darwin') {
    return () => {}
  }
  const gesture = new HistorySwipeGesture()
  let touchActive = false
  let scrollAwaitingTouch = false
  let armed = false
  let locked = false

  // Why: every settle path goes through here, which also unfreezes what the frame froze at lock.
  const disarm = (): void => {
    if (armed && !contents.isDestroyed()) {
      contents.send(HISTORY_SWIPE_GESTURE_CHANNEL, null)
    }
    armed = false
    locked = false
    scrollAwaitingTouch = false
  }

  const arm = (): void => {
    if (
      !contents.isDestroyed() &&
      !isSuppressed() &&
      systemPreferences.isSwipeTrackingFromScrollEventsEnabled()
    ) {
      armed = true
      contents.send(HISTORY_SWIPE_GESTURE_CHANNEL, gesture.begin())
    }
  }

  // Why: suppression can start after the last wheel sample, so recheck it before a commit.
  const settle = (update: HistorySwipeUpdate | null): void => {
    if (update) {
      onUpdate(update.kind === 'commit' && isSuppressed() ? { kind: 'cancel' } : update)
    }
  }

  const release = (): void => {
    disarm()
    settle(gesture.release())
  }

  const end = (): void => {
    disarm()
    settle(gesture.end())
  }

  // Why: losing focus or input ownership is not a release, so it never navigates.
  const cancel = (): void => {
    touchActive = false
    disarm()
    if (gesture.end()) {
      onUpdate({ kind: 'cancel' })
    }
  }

  // Why: arming requires a native trackpad touch begin so mouse wheels and momentum never swipe.
  const offPhase = onMacTrackpadPhase((phase) => {
    if (phase === 'begin') {
      touchActive = true
      // Why: the native begin is async, so without a blocking wheel listener it lands after the scroll begin.
      if (scrollAwaitingTouch) {
        scrollAwaitingTouch = false
        arm()
      }
    } else if (phase === 'cancel') {
      cancel()
    } else {
      touchActive = false
      release()
    }
  })
  if (!offPhase) {
    return () => {}
  }

  const onInput = (_event: Electron.Event, input: Electron.InputEvent): void => {
    if (input.type === 'gestureScrollBegin') {
      const hadTouch = touchActive
      touchActive = false
      end()
      if (hadTouch) {
        arm()
      } else if (!isSuppressed()) {
        // Why: a scroll injected while suppressed must stay unarmed even if a touch begins after suppression lifts.
        scrollAwaitingTouch = true
      }
    } else if (input.type === 'gestureScrollEnd') {
      end()
    }
  }

  const onNavigation = (
    details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
  ): void => {
    if (details.isMainFrame && !details.isSameDocument) {
      cancel()
    }
  }

  const onWheel = (event: Electron.IpcMainEvent, channel: string, ...args: unknown[]): void => {
    if (channel !== HISTORY_SWIPE_WHEEL_CHANNEL) {
      return
    }
    if (contents.isDestroyed()) {
      cancel()
      return
    }
    if (!contents.mainFrame || event.senderFrame !== contents.mainFrame) {
      return
    }
    const wheel = readHistorySwipeWheel(args[0])
    if (!wheel) {
      return
    }
    if (isSuppressed()) {
      cancel()
      return
    }
    const update = gesture.record(wheel)
    if (update?.kind === 'progress' && !locked) {
      if (canNavigate(update.direction)) {
        locked = true
        contents.send(HISTORY_SWIPE_LOCK_CHANNEL, wheel.gestureId)
      } else {
        // Why: page cannot navigate this way, so leave scrolling unlocked and stop reporting.
        disarm()
        gesture.end()
        return
      }
    }
    if (!gesture.isDeciding) {
      disarm()
    }
    if (update) {
      onUpdate(update)
    }
  }

  contents.on('input-event', onInput)
  contents.on('blur', cancel)
  contents.on('ipc-message', onWheel)
  contents.on('did-start-navigation', onNavigation)
  contents.once('destroyed', cancel)

  return () => {
    cancel()
    offPhase()
    if (!contents.isDestroyed()) {
      contents.off('input-event', onInput)
      contents.off('blur', cancel)
      contents.off('ipc-message', onWheel)
      contents.off('did-start-navigation', onNavigation)
      contents.off('destroyed', cancel)
    }
  }
}
