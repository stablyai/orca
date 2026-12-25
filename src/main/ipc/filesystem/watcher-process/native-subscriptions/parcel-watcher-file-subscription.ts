import { stat } from 'node:fs/promises'
import type { Event as ParcelWatcherEvent } from '@parcel/watcher'
import { WATCHER_ROOT_DELETED } from '../../../../filesystem/watcher-process/parcel-watcher-process-failure'
import { watchFileAcrossReplacement } from './rebinding-file-watch'

/** One regular file, followed across atomic replacement; deletion ends the watch as a deleted root does. */
export async function startFileWatcher(
  path: string,
  onEvents: (events: ParcelWatcherEvent[]) => void,
  flush: () => Promise<void>,
  onError: (message: string) => void
): Promise<{ unsubscribe: () => Promise<void> }> {
  if (!(await stat(path)).isFile()) {
    throw new Error(`File watcher target is not a regular file: ${path}`)
  }
  let ended = false
  let ready = false
  let startupError: Error | null = null
  const watch = watchFileAcrossReplacement(
    path,
    (type) => {
      if (ended) {
        return
      }
      if (type !== 'delete' && watch.isBound()) {
        onEvents([{ type: 'update', path }])
        return
      }
      ended = true
      onEvents([{ type: 'delete', path }])
      void watch.close()
      void flush().then(() => onError(WATCHER_ROOT_DELETED))
    },
    (error) => {
      if (!ready) {
        startupError ??= error
        return
      }
      if (!ended) {
        ended = true
        void watch.close()
        onError(error.message)
      }
    }
  )
  ready = true
  if (!watch.isBound()) {
    ended = true
    await watch.close()
    throw startupError ?? new Error(WATCHER_ROOT_DELETED)
  }
  return {
    unsubscribe: () => {
      ended = true
      return watch.close()
    }
  }
}
