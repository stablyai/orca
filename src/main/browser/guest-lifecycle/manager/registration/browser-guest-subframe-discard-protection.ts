import { randomUUID } from 'node:crypto'
import { BROWSER_GUEST_PROTECTION_CHALLENGE } from '../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import { readBrowserGuestCurrentFormData } from './browser-page-state-form-data'
import {
  applySubframeReportPayload,
  belongsToGuest,
  createSubframeState,
  frameKey,
  readChildFrames,
  readSubframesDiscardProtection,
  type SubframeProtection
} from './browser-guest-subframe-tree'

export { readSubframesDiscardProtection, type SubframeProtection }

const CHALLENGE_RETRY_DELAYS_MS = [250, 1_000, 3_000] as const
const DETACH_RECHECK_DELAY_MS = 50

export function createSubframeProtectionController(args: {
  guest: Electron.WebContents
  isGuestBlocked: () => boolean
  getSubframes: () => WeakMap<Electron.WebFrameMain, SubframeProtection>
  markFallbackPost: () => void
  publish: () => void
}) {
  const { guest, isGuestBlocked, getSubframes, markFallbackPost, publish } = args
  const framesById = new Map<string, Electron.WebFrameMain>()
  const unanswered = new Set<Electron.WebFrameMain>()
  let publishQueued = false
  let disposed = false
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let detachTimer: ReturnType<typeof setTimeout> | null = null

  const schedulePublish = (): void => {
    if (publishQueued || disposed) {
      return
    }
    publishQueued = true
    queueMicrotask(() => {
      publishQueued = false
      if (!disposed && !guest.isDestroyed()) {
        publish()
      }
    })
  }
  const indexFrame = (frame: Electron.WebFrameMain): void => {
    if (typeof frame.processId === 'number' && typeof frame.routingId === 'number') {
      framesById.set(frameKey(frame.processId, frame.routingId), frame)
    }
  }
  const resolveChildFrame = (
    processId: number,
    routingId: number
  ): Electron.WebFrameMain | null => {
    const key = frameKey(processId, routingId)
    const indexed = framesById.get(key)
    if (indexed && belongsToGuest(guest, indexed, getSubframes())) {
      return indexed
    }
    framesById.delete(key)
    const found =
      readChildFrames(guest)?.find(
        (frame) => frame.processId === processId && frame.routingId === routingId
      ) ?? null
    if (found) {
      framesById.set(key, found)
    }
    return found
  }
  const clearTimers = (): void => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    if (detachTimer !== null) {
      clearTimeout(detachTimer)
      detachTimer = null
    }
  }
  const scheduleRetry = (): void => {
    if (disposed || retryTimer !== null || unanswered.size === 0) {
      return
    }
    let minAttempts: number = CHALLENGE_RETRY_DELAYS_MS.length
    const subframes = getSubframes()
    for (const frame of unanswered) {
      const state = subframes.get(frame)
      if (!state || state.navigating || state.dirty !== null) {
        unanswered.delete(frame)
      } else if (state.retryAttempts < minAttempts) {
        minAttempts = state.retryAttempts
      }
    }
    if (minAttempts >= CHALLENGE_RETRY_DELAYS_MS.length || unanswered.size === 0) {
      return
    }
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (disposed || guest.isDestroyed() || guest.isCrashed() || isGuestBlocked()) {
        return
      }
      const subframesNow = getSubframes()
      for (const frame of Array.from(unanswered)) {
        const state = belongsToGuest(guest, frame, subframesNow) ? subframesNow.get(frame) : null
        if (
          !state ||
          state.navigating ||
          state.dirty !== null ||
          state.retryAttempts >= CHALLENGE_RETRY_DELAYS_MS.length
        ) {
          unanswered.delete(frame)
          continue
        }
        snapshotSubframe(frame, { deferPublish: true, retryAttempt: state.retryAttempts + 1 })
      }
      schedulePublish()
      scheduleRetry()
    }, CHALLENGE_RETRY_DELAYS_MS[minAttempts] ?? 3_000)
    retryTimer.unref?.()
  }
  const snapshotSubframe = (
    frame: Electron.WebFrameMain,
    options?: { deferPublish?: boolean; retryAttempt?: number }
  ): void => {
    if (guest.isDestroyed() || guest.isCrashed() || isGuestBlocked()) {
      return
    }
    indexFrame(frame)
    const subframes = getSubframes()
    const state = createSubframeState(subframes.get(frame), {
      generation: randomUUID(),
      retryAttempts: options?.retryAttempt ?? 0
    })
    subframes.set(frame, state)
    unanswered.add(frame)
    if (!options?.deferPublish) {
      schedulePublish()
    }
    try {
      frame.send(BROWSER_GUEST_PROTECTION_CHALLENGE, state.generation)
    } catch {
      // Clear failed generation so subsequent readiness or retry can re-challenge.
      state.generation = null
    }
    scheduleRetry()
  }
  const handleCommitted = (
    _event: Electron.Event,
    _url: string,
    _httpResponseCode: number,
    _httpStatusText: string,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number
  ): void => {
    if (isMainFrame) {
      return
    }
    const frame = resolveChildFrame(frameProcessId, frameRoutingId)
    if (frame) {
      getSubframes().delete(frame)
      snapshotSubframe(frame)
    } else {
      schedulePublish()
    }
  }
  const handleFinishedLoad = (
    _event: Electron.Event,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number
  ): void => {
    if (isMainFrame) {
      return
    }
    const frame = resolveChildFrame(frameProcessId, frameRoutingId)
    const state = frame ? getSubframes().get(frame) : undefined
    if (frame && (!state || state.navigating || state.generation === null)) {
      snapshotSubframe(frame)
    }
  }
  const handleFrameCreated = (
    _event: Electron.Event,
    details?: { frame?: Electron.WebFrameMain | null }
  ): void => {
    if (details?.frame && details.frame !== guest.mainFrame) {
      snapshotSubframe(details.frame)
    } else {
      schedulePublish()
    }
  }
  guest.on('frame-created', handleFrameCreated)
  guest.on('did-frame-navigate', handleCommitted)
  guest.on('did-frame-finish-load', handleFinishedLoad)
  return {
    reset: (): void => {
      framesById.clear()
      unanswered.clear()
      clearTimers()
    },
    snapshotSubframes: (forceAll: boolean): void => {
      const children = readChildFrames(guest)
      if (!children) {
        return
      }
      const subframes = getSubframes()
      let challenged = false
      for (const child of children) {
        indexFrame(child)
        const state = subframes.get(child)
        if (forceAll || !state || state.navigating || state.generation === null) {
          snapshotSubframe(child, { deferPublish: true })
          challenged = true
        }
      }
      if (challenged) {
        schedulePublish()
      }
    },
    handleChildNavigation: (
      isSameDocument: boolean,
      frame: Electron.WebFrameMain | null | undefined
    ): void => {
      if (!isSameDocument) {
        if (frame) {
          indexFrame(frame)
          unanswered.delete(frame)
          const subframes = getSubframes()
          subframes.set(frame, createSubframeState(subframes.get(frame), { navigating: true }))
        }
        schedulePublish()
        return
      }
      // Child history.replaceState/pushState can drop a subframe POST body from pageState while keeping the result on screen.
      if (!frame) {
        if (readBrowserGuestCurrentFormData(guest) !== 'none') {
          markFallbackPost()
        }
        schedulePublish()
        return
      }
      indexFrame(frame)
      const subframes = getSubframes()
      const existing = subframes.get(frame)
      if (existing?.postChecked || existing?.edited) {
        return
      }
      const isPost = readBrowserGuestCurrentFormData(guest) !== 'none'
      subframes.set(
        frame,
        existing
          ? Object.assign(existing, { postChecked: true, post: existing.post || isPost })
          : createSubframeState(undefined, { post: isPost, postChecked: true })
      )
      if (isPost) {
        schedulePublish()
      }
    },
    handleReport: (senderFrame: Electron.WebFrameMain, payload: object): void => {
      const subframes = getSubframes()
      if (!belongsToGuest(guest, senderFrame, subframes)) {
        return
      }
      if ('unloaded' in payload && payload.unloaded === true) {
        unanswered.delete(senderFrame)
        if (
          typeof senderFrame.processId === 'number' &&
          typeof senderFrame.routingId === 'number'
        ) {
          framesById.delete(frameKey(senderFrame.processId, senderFrame.routingId))
        }
        if (!disposed && detachTimer === null) {
          detachTimer = setTimeout(() => {
            detachTimer = null
            if (!disposed && !guest.isDestroyed()) {
              publish()
            }
          }, DETACH_RECHECK_DELAY_MS)
          detachTimer.unref?.()
        }
        return
      }
      if ('ready' in payload && payload.ready === true) {
        snapshotSubframe(senderFrame)
        return
      }
      const state = subframes.get(senderFrame)
      if (!isGuestBlocked() && state && applySubframeReportPayload(state, payload)) {
        unanswered.delete(senderFrame)
        schedulePublish()
      }
    },
    dispose: (): void => {
      disposed = true
      clearTimers()
      framesById.clear()
      unanswered.clear()
      guest.off('frame-created', handleFrameCreated)
      guest.off('did-frame-navigate', handleCommitted)
      guest.off('did-frame-finish-load', handleFinishedLoad)
    }
  }
}
