import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { filterPathsToRunningWslDistrosAsync } from '../../wsl/filesystem/wsl-running-path-filter'
import {
  createTranscriptNativeWatcher,
  type TranscriptNativeWatcher
} from '../../../shared/agent-hook-listener/transcripts/transcript-native-watcher'
import { parseSshTranscriptPath } from './ssh-transcript-path'

export function isWslTranscriptWatcherPath(filePath: string): boolean {
  return isWslUncPath(filePath)
}

export async function transcriptWatcherPathIsRunning(filePath: string): Promise<boolean> {
  return (
    !isWslTranscriptWatcherPath(filePath) ||
    (await filterPathsToRunningWslDistrosAsync([filePath])).length > 0
  )
}

export function createRunningGuardedTranscriptNativeWatcher(
  filePath: string,
  onEvent: () => void,
  onRetry: () => void
): TranscriptNativeWatcher {
  // Remote files use host-side stat reconciliation; native fs.watch cannot observe them here.
  if (isWslTranscriptWatcherPath(filePath) || parseSshTranscriptPath(filePath)) {
    return {
      bind: () => false,
      dispose: () => {},
      invalidate: () => {},
      needsRebind: () => false
    }
  }
  let watcher: TranscriptNativeWatcher
  watcher = createTranscriptNativeWatcher(
    filePath,
    () => {
      if (!watcher.needsRebind()) {
        onEvent()
      }
    },
    () => {
      onRetry()
    },
    // macOS directory watches share libuv's FSEvents stream, whose close blocks main for seconds
    // while fseventsd is slow; a file watch uses kqueue, and replacement rebinds after the drain.
    { watchParent: process.platform !== 'darwin' }
  )
  return watcher
}
