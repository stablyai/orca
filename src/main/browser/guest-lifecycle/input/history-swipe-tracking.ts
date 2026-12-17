import { systemPreferences } from 'electron'
import {
  HISTORY_SWIPE_GESTURE_CHANNEL,
  HISTORY_SWIPE_LOCK_CHANNEL,
  HISTORY_SWIPE_WHEEL_CHANNEL,
  HistorySwipeGesture,
  readHistorySwipeWheel,
  type HistorySwipeDirection,
  type HistorySwipeUpdate
} from '../../../../shared/history-swipe/history-swipe-gesture'
import { onMacTrackpadPhase } from './macos-trackpad-lift'

export {
  canAppHistorySwipe,
  canHistorySwipeNavigate,
  routeHistorySwipe,
  sendHistoryNavigation,
  trackAppHistorySwipeAvailability,
  type HistorySwipeAppSurfaceTarget
} from './history-swipe-routing'

/**
 * macOS two-finger history swipe: main sees the native gesture bounds, the frame's preload reports
 * wheel samples (and whether a scroller owns them), and one recognizer commits at most one step.
 */
export function trackHistorySwipe({
  contents,
  isSuppressed,
  allowAppSurfaceTargets = false,
  canNavigate = () => true,
  onUpdate
}: {
  contents: Electron.WebContents
  isSuppressed: () => boolean
  /** Trusted app window only: untrusted guest WebContents must never supply app surface targets. */
  allowAppSurfaceTargets?: boolean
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
  let landingCaptured = false
  let remotePageId: string | null = null
  let botItemPaneId: string | null = null

  // Why: every settle path goes through here, which also unfreezes what the frame froze at lock.
  const disarm = (): void => {
    if (armed && !contents.isDestroyed()) {
      contents.send(HISTORY_SWIPE_GESTURE_CHANNEL, null)
    }
    armed = false
    locked = false
    scrollAwaitingTouch = false
    landingCaptured = false
    remotePageId = null
    botItemPaneId = null
  }

  const attachSurfaceTarget = (update: HistorySwipeUpdate): HistorySwipeUpdate => {
    if (update.kind === 'cancel') {
      return update
    }
    if (remotePageId) {
      return { ...update, remotePageId }
    }
    if (botItemPaneId && update.direction === 'back') {
      return { ...update, botItemPaneId }
    }
    return update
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
  const settleGesture = (settleFn: () => HistorySwipeUpdate | null): void => {
    const targetRemotePageId = remotePageId
    const targetBotItemPaneId = botItemPaneId
    disarm()
    remotePageId = targetRemotePageId
    botItemPaneId = targetBotItemPaneId
    const settled = settleFn()
    const decorated = settled ? attachSurfaceTarget(settled) : null
    remotePageId = null
    botItemPaneId = null
    if (decorated) {
      onUpdate(decorated.kind === 'commit' && isSuppressed() ? { kind: 'cancel' } : decorated)
    }
  }

  const release = (): void => settleGesture(() => gesture.release())

  const end = (): void => settleGesture(() => gesture.end())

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
    // Why: routing target is fixed where the gesture started, not by later momentum samples.
    if (allowAppSurfaceTargets && !landingCaptured && !wheel.blocked) {
      landingCaptured = true
      remotePageId = wheel.remotePageId ?? null
      botItemPaneId = remotePageId ? null : (wheel.botItemPaneId ?? null)
    }
    if (isSuppressed()) {
      cancel()
      return
    }
    const update = gesture.record(wheel)
    if (update?.kind === 'progress' && !locked) {
      const hasSurfaceTarget =
        Boolean(remotePageId) || (Boolean(botItemPaneId) && update.direction === 'back')
      if (hasSurfaceTarget || canNavigate(update.direction)) {
        locked = true
        contents.send(HISTORY_SWIPE_LOCK_CHANNEL, wheel.gestureId)
      } else {
        // Why: surface cannot navigate this way, so leave scrolling unlocked and stop reporting.
        disarm()
        gesture.end()
        return
      }
    }
    if (!gesture.isDeciding) {
      disarm()
    }
    if (update) {
      onUpdate(attachSurfaceTarget(update))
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
