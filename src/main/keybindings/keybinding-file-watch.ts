import { watchForPathAvailability } from '../filesystem/path-availability-watch'
import { watchFileAcrossReplacement } from '../ipc/filesystem/watcher-process/native-subscriptions/rebinding-file-watch'
import type { KeybindingService } from './keybinding-service'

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

  const applyChange = (): void => {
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

  // A missing file has nothing to bind, so its folder reports when it appears.
  const followFile = (): void => {
    if (closed || fileWatch.isBound()) {
      stopWaitingForFile?.()
      stopWaitingForFile = null
      return
    }
    stopWaitingForFile ??= watchForPathAvailability(path, () => {
      stopWaitingForFile = null
      void refresh()
    })
  }

  const fileWatch = watchFileAcrossReplacement(
    path,
    () => {
      applyChange()
      followFile()
    },
    (error) => {
      logFailure('watch', error)
      followFile()
    },
    // Deferred so startup never blocks on a stat.
    { deferInitialBind: true }
  )
  const refresh = (): Promise<void> => fileWatch.refresh().then(followFile)
  void refresh()

  return () => {
    closed = true
    followFile()
    void fileWatch.close()
  }
}
