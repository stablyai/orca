import type { BrowserGuestDiscardProtection } from '../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import { onBrowserGuestUnloadInterrupted } from '../../navigation/browser-guest-unload-policy'
import {
  hasRecentBrowserGuestAudio,
  readBrowserGuestHiddenEpisode
} from './browser-guest-idle-protection'
import { readBrowserGuestCurrentFormDataCount } from './browser-page-state-form-data'
import {
  readSubframesDiscardProtection,
  type SubframeProtection
} from './browser-guest-subframe-tree'

export type ProtectionOwner = {
  generation: string | null
  dirty: boolean | null
  navigating: boolean
  currentEdited: boolean
  currentPost: boolean
  pendingSameDocPostCount: number | 'unknown' | null
  mediaGranted: boolean
  unavailable: boolean
  // Null until the private observer reports them for the current challenge.
  pictureInPicture: boolean | null
  pdf: boolean | null
  subframes: WeakMap<Electron.WebFrameMain, SubframeProtection>
  resetProvenZeroPost: () => void
  refresher: ReturnType<typeof createGuestProtectionRefresher>
  changed: () => void
}

export type GuestFormDataTracker = ReturnType<typeof createGuestFormDataTracker>

/** Caches proven-zero POST presence until a navigation or frame creation can introduce a form body. */
export function createGuestFormDataTracker(guest: Electron.WebContents) {
  let provenZeroPost = false
  const readCount = (): number | 'unknown' => {
    if (provenZeroPost) {
      return 0
    }
    const count = readBrowserGuestCurrentFormDataCount(guest)
    if (count === 0) {
      provenZeroPost = true
    }
    return count
  }
  return {
    readCount,
    reset: () => {
      provenZeroPost = false
    },
    didDropPostBody: (beforeCount: number | 'unknown') => {
      const afterCount = readCount()
      return beforeCount === 'unknown' || afterCount === 'unknown' || afterCount < beforeCount
    }
  }
}

export function evaluateGuestDiscardProtection(
  guest: Electron.WebContents,
  owner: ProtectionOwner | undefined
): BrowserGuestDiscardProtection {
  const result = (
    protection: BrowserGuestDiscardProtection['protection'],
    reason: BrowserGuestDiscardProtection['reason']
  ): BrowserGuestDiscardProtection => ({ webContentsId: guest.id, protection, reason })
  if (guest.isDestroyed() || guest.isCrashed()) {
    return result('gone', 'gone')
  }
  if (!owner || owner.unavailable || owner.navigating || owner.dirty === null) {
    return result('unknown', 'observer')
  }
  if (owner.dirty) {
    return result('protected', 'edits')
  }
  // Restore reloads a POST entry as a plain GET, so reopening a POST result would show another page.
  if (owner.currentPost || owner.pendingSameDocPostCount !== null) {
    return result('protected', 'post')
  }
  if (owner.pictureInPicture === null || owner.pdf === null) {
    return result('unknown', 'observer')
  }
  if (owner.pictureInPicture) {
    return result('protected', 'picture-in-picture')
  }
  if (owner.pdf) {
    return result('protected', 'pdf')
  }
  const subframeResult = readSubframesDiscardProtection(guest, owner.subframes)
  if (subframeResult) {
    return result(subframeResult.protection, subframeResult.reason)
  }
  if (guest.isCurrentlyAudible()) {
    return result('protected', 'audio')
  }
  if (owner.mediaGranted) {
    return result('protected', 'capture')
  }
  try {
    // Only web and data pages can be freed; files and workspace documents stay.
    if (!/^(https?|data):/i.test(guest.getURL())) {
      return result('protected', 'url')
    }
  } catch {
    return result('unknown', 'observer')
  }
  return result('discardable', 'clean')
}

const REFRESH_CHALLENGE_TIMEOUT_MS = 500
const REFRESH_RETRY_BACKOFF_MS = 5_000

type FrameReport = Pick<ProtectionOwner, 'generation' | 'dirty' | 'pictureInPicture' | 'pdf'>

/** Validate each reply in constant time. Only the last clean reply needs the current live tree. */
export function createGuestProtectionRefresher(args: {
  guest: Electron.WebContents
  documentPreview?: boolean
  readProtection: () => BrowserGuestDiscardProtection
  challengeAllFrames: () => boolean
  changed: (rearmIdle: boolean) => void
}) {
  let published: BrowserGuestDiscardProtection | undefined
  let hadPictureInPicture = false
  let waitingForLoad = false
  let stopWatchingUnload: (() => void) | undefined
  let retryEpisode: ReturnType<typeof readBrowserGuestHiddenEpisode>
  let retry: ReturnType<typeof setTimeout> | undefined
  const canRetry = (episode: NonNullable<typeof retryEpisode>): boolean =>
    !episode.retriedRefresh && episode === readBrowserGuestHiddenEpisode(args.guest)
  const cancelRetry = (): void => {
    waitingForLoad = false
    stopWatchingUnload?.()
    stopWatchingUnload = undefined
    retryEpisode = undefined
    clearTimeout(retry)
    retry = undefined
  }
  // A preview reopens from its file. Ordinary browser history cannot restore that URL.
  const canRelease = (state: BrowserGuestDiscardProtection): boolean =>
    state.protection === 'discardable' || (args.documentPreview === true && state.reason === 'url')
  const readyToRearm = (state: BrowserGuestDiscardProtection): boolean =>
    !waitingForLoad &&
    // A recent-audio veto at admission needs its own wakeup, even if playback already stopped.
    !hasRecentBrowserGuestAudio(args.guest, publish) &&
    (canRelease(state) || (args.documentPreview === true && state.protection === 'unknown')) &&
    !args.guest.isLoading() &&
    !args.guest.isDevToolsOpened()
  const publish = (invalidateDocument = false): BrowserGuestDiscardProtection => {
    const next = args.readProtection()
    const episode = retryEpisode
    const clean = (hadPictureInPicture || episode !== undefined) && readyToRearm(next)
    const cleared = hadPictureInPicture && clean && canRelease(next)
    if (cleared) {
      hadPictureInPicture = false
      cancelRetry()
    } else if (episode && clean && !retry && canRetry(episode)) {
      // Clean reports can request one new admission, never authorize the interrupted attempt.
      retry = setTimeout(() => {
        retry = undefined
        if (!canRetry(episode)) {
          retryEpisode = undefined
          return
        }
        if (!readyToRearm(args.readProtection())) {
          return
        }
        retryEpisode = undefined
        episode.retriedRefresh = true
        args.changed(true)
      }, REFRESH_RETRY_BACKOFF_MS)
      retry.unref?.()
    }
    if (
      cleared ||
      invalidateDocument ||
      published?.protection !== next.protection ||
      published.reason !== next.reason
    ) {
      published = next
      args.changed(cleared)
    }
    return next
  }
  const outstanding = new Set<string>()
  let challenging = false
  let finish: ((outcome: 'admit' | 'reject' | 'interrupted') => void) | undefined
  const clear = (): void => {
    cancelRetry()
    finish?.('reject')
  }
  const rememberInterruption = (episode: typeof retryEpisode): boolean => {
    if (!episode || !canRetry(episode)) {
      return false
    }
    if (retryEpisode && episode !== retryEpisode) {
      cancelRetry()
    }
    retryEpisode = episode
    return true
  }
  const isTransient = (reason: BrowserGuestDiscardProtection['reason']): boolean =>
    reason === 'observer' || reason === 'frames' || reason === 'audio' || reason === 'devtools'
  const noteIdleDiscard = (state = published ?? args.readProtection()): void => {
    const { reason } = state
    if (!finish && (isTransient(reason) || reason === 'clean') && !readyToRearm(state)) {
      rememberInterruption(readBrowserGuestHiddenEpisode(args.guest))
    }
  }
  const checkComplete = (): void => {
    if (finish && !challenging && outstanding.size === 0) {
      const state = publish()
      const veto = isTransient(state.reason) ? 'interrupted' : 'reject'
      finish(canRelease(state) ? 'admit' : veto)
    }
  }
  const refresh = (signal?: AbortSignal, timeoutMs = REFRESH_CHALLENGE_TIMEOUT_MS) => {
    if (signal?.aborted || finish) {
      return Promise.resolve(false)
    }
    const current = args.readProtection()
    const retryPreview = args.documentPreview && current.protection === 'unknown'
    if (!retryPreview && !canRelease(current) && current.reason !== 'picture-in-picture') {
      noteIdleDiscard(current)
      return Promise.resolve(false)
    }
    cancelRetry()
    const episode = readBrowserGuestHiddenEpisode(args.guest)
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        finish?.('interrupted')
        if (retryEpisode) {
          // A detached frame may have left the live tree clean before the timeout.
          publish()
        }
      }, timeoutMs)
      timer.unref?.()
      finish = (outcome) => {
        finish = undefined
        outstanding.clear()
        clearTimeout(timer)
        signal?.removeEventListener('abort', clear)
        if (outcome === 'interrupted') {
          rememberInterruption(episode)
        } else if (outcome === 'admit' && signal && episode && !episode.retriedRefresh) {
          stopWatchingUnload = onBrowserGuestUnloadInterrupted(signal, () => {
            stopWatchingUnload = undefined
            if (rememberInterruption(episode) && !waitingForLoad) {
              args.challengeAllFrames()
            }
          })
        }
        resolve(outcome === 'admit')
      }
      signal?.addEventListener('abort', clear, { once: true })
      challenging = true
      try {
        if (!args.challengeAllFrames()) {
          finish?.('interrupted')
        }
      } finally {
        challenging = false
      }
      checkComplete()
    })
  }
  return {
    noteIdleDiscard,
    refresh,
    publish,
    reset(): void {
      hadPictureInPicture = false
      clear()
    },
    interrupt(cause: 'navigation' | 'stall'): void {
      finish?.('interrupted')
      waitingForLoad ||= cause === 'navigation' && Boolean(retryEpisode || stopWatchingUnload)
      clearTimeout(retry)
      retry = undefined
    },
    resumeAfterNavigation(needsSnapshot = false): boolean {
      if ((!waitingForLoad && !needsSnapshot) || args.guest.isLoading()) {
        return false
      }
      waitingForLoad = false
      // If the native veto is still pending, its callback will start the fresh challenges.
      return Boolean(retryEpisode && canRetry(retryEpisode) && args.challengeAllFrames())
    },
    abortForSameDocumentNavigation(): void {
      if (finish) {
        finish('interrupted')
        // Only reports for the new challenges can rearm the hidden episode.
        args.challengeAllFrames()
      }
    },
    challenge(previous: string | null | undefined, generation: string): void {
      if (finish) {
        if (previous) {
          outstanding.delete(previous)
        }
        outstanding.add(generation)
      }
    },
    report(frame: FrameReport): boolean {
      hadPictureInPicture ||= frame.pictureInPicture === true
      if (!finish || !frame.generation) {
        return false
      }
      if (frame.dirty !== false || frame.pictureInPicture !== false || frame.pdf !== false) {
        clear()
        return false
      }
      if (outstanding.delete(frame.generation)) {
        checkComplete()
      }
      return true
    }
  }
}
