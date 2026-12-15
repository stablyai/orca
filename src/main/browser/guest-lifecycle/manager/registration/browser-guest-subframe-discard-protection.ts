import { randomUUID } from 'node:crypto'
import {
  BROWSER_GUEST_PROTECTION_CHALLENGE,
  type BrowserGuestDiscardProtection
} from '../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'

export type SubframeProtection = {
  generation: string | null
  dirty: boolean | null
  edited: boolean
  navigating: boolean
  pictureInPicture: boolean | null
  pdf: boolean | null
}

function isWebFrameMain(value: unknown): value is Electron.WebFrameMain {
  return typeof value === 'object' && value !== null && 'send' in value
}

export function readChildFrames(guest: Electron.WebContents): Electron.WebFrameMain[] | null {
  try {
    // Electron can omit or throw for the frame list of a disposed render frame.
    const mainFrame = guest.mainFrame
    const subtree: unknown = mainFrame.framesInSubtree
    if (Array.isArray(subtree)) {
      const children: Electron.WebFrameMain[] = []
      for (const frame of subtree) {
        if (!isWebFrameMain(frame)) {
          return null
        }
        if (frame !== mainFrame) {
          children.push(frame)
        }
      }
      return children
    }
    const frames: unknown = mainFrame.frames
    if (!Array.isArray(frames)) {
      return null
    }
    const children: Electron.WebFrameMain[] = []
    const walk = (list: unknown): boolean => {
      if (!Array.isArray(list)) {
        return false
      }
      for (const frame of list) {
        if (!isWebFrameMain(frame)) {
          return false
        }
        children.push(frame)
        if ('frames' in frame && frame.frames !== undefined && !walk(frame.frames)) {
          return false
        }
      }
      return true
    }
    return walk(frames) ? children : null
  } catch {
    return null
  }
}

export function findChildFrame(
  guest: Electron.WebContents,
  processId: number,
  routingId: number
): Electron.WebFrameMain | null {
  const children = readChildFrames(guest)
  if (!children) {
    return null
  }
  return (
    children.find((frame) => frame.processId === processId && frame.routingId === routingId) ?? null
  )
}

export function readSubframesDiscardProtection(
  guest: Electron.WebContents,
  subframes: WeakMap<Electron.WebFrameMain, SubframeProtection>
): Pick<BrowserGuestDiscardProtection, 'protection' | 'reason'> | null {
  const childFrames = readChildFrames(guest)
  if (childFrames === null) {
    return { protection: 'unknown', reason: 'frames' }
  }
  for (const child of childFrames) {
    const state = subframes.get(child)
    if (state?.dirty) {
      return { protection: 'protected', reason: 'edits' }
    }
    if (state?.pictureInPicture) {
      return { protection: 'protected', reason: 'picture-in-picture' }
    }
    if (state?.pdf) {
      return { protection: 'protected', reason: 'pdf' }
    }
  }
  // Fail closed for any child frame that has not answered the current preload challenge.
  for (const child of childFrames) {
    const state = subframes.get(child)
    if (
      !state ||
      state.navigating ||
      state.dirty === null ||
      state.pictureInPicture === null ||
      state.pdf === null
    ) {
      return { protection: 'unknown', reason: 'frames' }
    }
  }
  return null
}

export function createSubframeProtectionController(args: {
  guest: Electron.WebContents
  isGuestBlocked: () => boolean
  getSubframes: () => WeakMap<Electron.WebFrameMain, SubframeProtection>
  publish: () => void
}) {
  const { guest, isGuestBlocked, getSubframes, publish } = args
  const snapshotSubframe = (frame: Electron.WebFrameMain): void => {
    if (guest.isDestroyed() || guest.isCrashed() || isGuestBlocked()) {
      return
    }
    const subframes = getSubframes()
    const existing = subframes.get(frame)
    const state: SubframeProtection = {
      generation: randomUUID(),
      dirty: null,
      edited: existing?.edited ?? false,
      navigating: false,
      pictureInPicture: null,
      pdf: null
    }
    subframes.set(frame, state)
    publish()
    try {
      frame.send(BROWSER_GUEST_PROTECTION_CHALLENGE, state.generation)
    } catch {
      // Missing observers stay unobserved until a real readiness event rebinds them.
    }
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
    const frame = findChildFrame(guest, frameProcessId, frameRoutingId)
    if (frame) {
      getSubframes().delete(frame)
      snapshotSubframe(frame)
    } else {
      publish()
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
    const frame = findChildFrame(guest, frameProcessId, frameRoutingId)
    if (!frame) {
      return
    }
    const state = getSubframes().get(frame)
    if (!state || state.navigating || state.generation === null) {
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
      publish()
    }
  }
  guest.on('frame-created', handleFrameCreated)
  guest.on('did-frame-navigate', handleCommitted)
  guest.on('did-frame-finish-load', handleFinishedLoad)
  return {
    snapshotSubframes: (forceAll: boolean): void => {
      const children = readChildFrames(guest)
      if (!children) {
        return
      }
      const subframes = getSubframes()
      for (const child of children) {
        const state = subframes.get(child)
        if (forceAll || !state || state.navigating || state.generation === null) {
          snapshotSubframe(child)
        }
      }
    },
    markNavigating: (frame: Electron.WebFrameMain): void => {
      const subframes = getSubframes()
      const existing = subframes.get(frame)
      subframes.set(frame, {
        generation: null,
        dirty: null,
        edited: existing?.edited ?? false,
        navigating: true,
        pictureInPicture: null,
        pdf: null
      })
    },
    handleReport: (senderFrame: Electron.WebFrameMain, payload: object): void => {
      const children = readChildFrames(guest)
      if (!children || !children.includes(senderFrame)) {
        return
      }
      if ('ready' in payload && payload.ready === true) {
        snapshotSubframe(senderFrame)
        return
      }
      const state = getSubframes().get(senderFrame)
      if (
        isGuestBlocked() ||
        !state ||
        state.navigating ||
        !state.generation ||
        !('generation' in payload) ||
        payload.generation !== state.generation ||
        !('dirty' in payload) ||
        typeof payload.dirty !== 'boolean'
      ) {
        return
      }
      if (payload.dirty) {
        state.edited = true
      }
      state.dirty = state.edited || payload.dirty
      state.pictureInPicture =
        'pictureInPicture' in payload && typeof payload.pictureInPicture === 'boolean'
          ? payload.pictureInPicture
          : null
      state.pdf =
        'contentType' in payload && typeof payload.contentType === 'string'
          ? payload.contentType === 'application/pdf'
          : null
      publish()
    },
    dispose: (): void => {
      guest.off('frame-created', handleFrameCreated)
      guest.off('did-frame-navigate', handleCommitted)
      guest.off('did-frame-finish-load', handleFinishedLoad)
    }
  }
}
