import { watchForPathAvailability } from '../filesystem/path-availability-watch'
import { watchFileAcrossReplacement } from '../ipc/filesystem/watcher-process/native-subscriptions/rebinding-file-watch'
import type { KeybindingService } from './keybinding-service'

const BIND_RETRY_MIN_MS = 1_000
const BIND_RETRY_MAX_MS = 60_000

function logFailure(step: string, error: unknown): void {
  console.error(`[keybindings] File change: ${step} failed:`, error)
}

/** Applies outside edits without a restart; the file watch's event coalescing is the debounce. */
export function watchKeybindingFile({
  keybindings,
  onChanged
}: {
  keybindings: Pick<KeybindingService, 'getPath' | 'reloadIfChanged'>
  onChanged: () => Promise<void> | void
}): () => void {
  const path = keybindings.getPath()
  let closed = false
  let stopWaitingForFile: (() => void) | null = null
  let bindRetry: ReturnType<typeof setTimeout> | undefined
  let bindRetryMs = BIND_RETRY_MIN_MS

  const applyChange = (): void => {
    if (closed) {
      return
    }
    try {
      const snapshot = keybindings.reloadIfChanged()
      if (snapshot) {
        void import('./keybindings-broadcast')
          .then(({ broadcastKeybindingsChanged }) => broadcastKeybindingsChanged(snapshot))
          .catch((error: unknown) => logFailure('broadcast', error))
        void Promise.resolve()
          .then(onChanged)
          .catch((error: unknown) => logFailure('plugin reconcile', error))
      }
    } catch (error) {
      logFailure('reload', error)
    }
  }

  const stopWaiting = (): void => {
    stopWaitingForFile?.()
    stopWaitingForFile = null
    clearTimeout(bindRetry)
    bindRetry = undefined
  }

  // A missing file has nothing to bind, so its folder reports when it appears.
  const followFile = (): void => {
    if (closed || fileWatch.isBound()) {
      bindRetryMs = BIND_RETRY_MIN_MS
      stopWaiting()
      return
    }
    if (bindRetry === undefined) {
      stopWaitingForFile ??= watchForPathAvailability(path, () => {
        stopWaitingForFile = null
        void refresh()
      })
    }
  }

  // The folder wait fires at once for a file that exists but cannot be watched (EMFILE, EACCES), so back off instead.
  const retryBind = (): void => {
    if (closed || bindRetry !== undefined) {
      return
    }
    stopWaiting()
    bindRetry = setTimeout(() => {
      bindRetry = undefined
      void refresh()
    }, bindRetryMs)
    bindRetry.unref?.()
    bindRetryMs = Math.min(bindRetryMs * 2, BIND_RETRY_MAX_MS)
  }

  const fileWatch = watchFileAcrossReplacement(
    path,
    () => {
      applyChange()
      followFile()
    },
    (error) => {
      logFailure('watch', error)
      retryBind()
    },
    // Deferred so startup never blocks on a stat.
    { deferInitialBind: true }
  )
  const refresh = (): Promise<void> => fileWatch.refresh().then(followFile)
  // The first bind records the file as its baseline without a change, so catch edits made since startup read it.
  void refresh().then(applyChange)

  return () => {
    closed = true
    followFile()
    void fileWatch.close()
  }
}
