import {
  createTranscriptNativeWatcher,
  type TranscriptNativeWatcher
} from '../../../shared/agent-hook-listener/transcripts/transcript-native-watcher'

/** One native watch on a transcript that fires once, on its first change or error, then closes.
 *  Null where it can't bind (a remote or unwatchable filesystem): the caller keeps its timer. */
export function watchTranscriptOnce(
  transcriptPath: string,
  onChange: () => void
): TranscriptNativeWatcher | null {
  let fired = false
  const fire = (): void => {
    watcher.dispose()
    if (!fired) {
      fired = true
      onChange()
    }
  }
  const watcher = createTranscriptNativeWatcher(transcriptPath, fire, fire, { watchParent: false })
  if (!watcher.bind()) {
    watcher.dispose()
    return null
  }
  return watcher
}
