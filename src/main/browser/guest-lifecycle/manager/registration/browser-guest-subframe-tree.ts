import type { BrowserGuestDiscardProtection } from '../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'

export type SubframeProtection = {
  generation: string | null
  dirty: boolean | null
  edited: boolean
  post: boolean
  postChecked: boolean
  navigating: boolean
  pictureInPicture: boolean | null
  pdf: boolean | null
  retryAttempts: number
}

function isWebFrameMain(value: unknown): value is Electron.WebFrameMain {
  return typeof value === 'object' && value !== null && 'send' in value
}

export function frameKey(processId: number, routingId: number): string {
  return `${processId}:${routingId}`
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

export function belongsToGuest(
  guest: Electron.WebContents,
  frame: Electron.WebFrameMain,
  subframes: WeakMap<Electron.WebFrameMain, SubframeProtection>
): boolean {
  try {
    if (frame === guest.mainFrame) {
      return false
    }
    if ('top' in frame && frame.top !== undefined) {
      return frame.top === guest.mainFrame
    }
  } catch {
    return false
  }
  return subframes.has(frame) || (readChildFrames(guest)?.includes(frame) ?? false)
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
    if (state?.post) {
      return { protection: 'protected', reason: 'post' }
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

export function createSubframeState(
  existing?: SubframeProtection,
  overrides?: Partial<SubframeProtection>
): SubframeProtection {
  return {
    generation: null,
    dirty: null,
    edited: existing?.edited ?? false,
    post: existing?.post ?? false,
    postChecked: existing?.postChecked ?? false,
    navigating: false,
    pictureInPicture: null,
    pdf: null,
    retryAttempts: 0,
    ...overrides
  }
}

export function applySubframeReportPayload(state: SubframeProtection, payload: object): boolean {
  if (
    state.navigating ||
    !state.generation ||
    !('generation' in payload) ||
    payload.generation !== state.generation ||
    !('dirty' in payload) ||
    typeof payload.dirty !== 'boolean'
  ) {
    return false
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
  return true
}
