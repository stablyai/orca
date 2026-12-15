import type { BrowserGuestDiscardProtection } from '../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'

export type SubframeProtection = {
  generation: string | null
  challenged: boolean
  dirty: boolean | null
  edited: boolean
  post: boolean
  provenNonPost: boolean
  pendingSameDocPostCount: number | 'unknown' | null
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
    if (state && (state.post || state.pendingSameDocPostCount !== null)) {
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
    challenged: existing?.challenged ?? false,
    dirty: null,
    edited: existing?.edited ?? false,
    post: existing?.post ?? false,
    provenNonPost: existing?.provenNonPost ?? false,
    pendingSameDocPostCount: existing?.pendingSameDocPostCount ?? null,
    navigating: false,
    pictureInPicture: null,
    pdf: null,
    retryAttempts: existing?.retryAttempts ?? 0,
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
  // A valid response proves the frame reachable again, so later invalidations (e.g. HTTP 204) can re-challenge it.
  if (state.dirty !== null && state.pictureInPicture !== null && state.pdf !== null) {
    state.retryAttempts = 0
  }
  return true
}

export function createSubframeFrameIndex(
  guest: Electron.WebContents,
  getSubframes: () => WeakMap<Electron.WebFrameMain, SubframeProtection>
) {
  const framesById = new Map<string, Electron.WebFrameMain>()
  const keyByFrame = new WeakMap<Electron.WebFrameMain, string>()
  const tracked = new Set<Electron.WebFrameMain>()
  const unanswered = new Set<Electron.WebFrameMain>()
  const index = (frame: Electron.WebFrameMain): void => {
    tracked.add(frame)
    if (typeof frame.processId === 'number' && typeof frame.routingId === 'number') {
      const nextKey = frameKey(frame.processId, frame.routingId)
      const prevKey = keyByFrame.get(frame)
      if (prevKey && prevKey !== nextKey && framesById.get(prevKey) === frame) {
        framesById.delete(prevKey)
      }
      keyByFrame.set(frame, nextKey)
      framesById.set(nextKey, frame)
    }
  }
  return {
    tracked,
    unanswered,
    index,
    forgetHint: (frame: Electron.WebFrameMain | null | undefined): void => {
      if (!frame || frame === guest.mainFrame) {
        return
      }
      unanswered.delete(frame)
      const prevKey = keyByFrame.get(frame)
      if (prevKey && framesById.get(prevKey) === frame) {
        framesById.delete(prevKey)
      }
      keyByFrame.delete(frame)
      if (typeof frame.processId === 'number' && typeof frame.routingId === 'number') {
        const currentKey = frameKey(frame.processId, frame.routingId)
        if (framesById.get(currentKey) === frame) {
          framesById.delete(currentKey)
        }
      }
    },
    reconcile: (liveChildren: readonly Electron.WebFrameMain[] | null): void => {
      if (!liveChildren) {
        return
      }
      const live = new Set(liveChildren)
      for (const frame of tracked) {
        if (!live.has(frame)) {
          tracked.delete(frame)
          unanswered.delete(frame)
        }
      }
      for (const [key, frame] of framesById) {
        if (
          !live.has(frame) ||
          typeof frame.processId !== 'number' ||
          typeof frame.routingId !== 'number' ||
          frameKey(frame.processId, frame.routingId) !== key
        ) {
          framesById.delete(key)
        }
      }
    },
    resolve: (processId: number, routingId: number): Electron.WebFrameMain | null => {
      const key = frameKey(processId, routingId)
      const indexed = framesById.get(key)
      if (
        indexed &&
        indexed.processId === processId &&
        indexed.routingId === routingId &&
        belongsToGuest(guest, indexed, getSubframes())
      ) {
        return indexed
      }
      framesById.delete(key)
      const found =
        readChildFrames(guest)?.find(
          (frame) => frame.processId === processId && frame.routingId === routingId
        ) ?? null
      if (found) {
        index(found)
      }
      return found
    },
    clear: (): void => {
      framesById.clear()
      tracked.clear()
      unanswered.clear()
    }
  }
}

export function clearSubframeChallenges(
  tracked: ReadonlySet<Electron.WebFrameMain>,
  subframes: WeakMap<Electron.WebFrameMain, SubframeProtection>
): void {
  for (const frame of tracked) {
    const state = subframes.get(frame)
    if (state) {
      state.generation = state.dirty = state.pictureInPicture = state.pdf = null
    }
  }
}

export function shouldChallengeSubframe(
  state: SubframeProtection | undefined,
  mode: 'missing' | 'rechallenge' | 'reset',
  maxAttempts: number,
  allowClearNavigating: boolean
): boolean {
  if (state?.navigating) {
    return allowClearNavigating
  }
  return (
    mode === 'reset' ||
    !state ||
    !state.challenged ||
    (mode === 'rechallenge' && state.dirty === null && state.retryAttempts < maxAttempts)
  )
}

export function pruneUnansweredAndFindMinAttempts(
  unanswered: Set<Electron.WebFrameMain>,
  subframes: WeakMap<Electron.WebFrameMain, SubframeProtection>,
  maxAttempts: number
): number {
  let minAttempts = maxAttempts
  for (const frame of unanswered) {
    const state = subframes.get(frame)
    if (!state || state.navigating || state.dirty !== null) {
      unanswered.delete(frame)
    } else if (state.retryAttempts < minAttempts) {
      minAttempts = state.retryAttempts
    }
  }
  return minAttempts
}
