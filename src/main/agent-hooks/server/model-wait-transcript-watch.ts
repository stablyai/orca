import { stat } from 'node:fs/promises'
import {
  createTranscriptNativeWatcher,
  type TranscriptNativeWatcher
} from '../../../shared/agent-hook-listener/transcripts/transcript-native-watcher'

/** One native watch on a transcript that fires once, on its first change or error, then closes.
 *  `stamp` is the transcript as last read: a change before the watch bound fires it at once.
 *  Null where it can't bind (a remote or unwatchable filesystem): the caller keeps its timer. */
export function watchTranscriptOnce(
  transcriptPath: string,
  stamp: string | undefined,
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
  void rolloutStamp(transcriptPath).then((now) => {
    if (now !== stamp) {
      fire()
    }
  })
  return watcher
}

/** A transcript's size and change time; undefined when it can't be read. */
export async function rolloutStamp(path: string | undefined): Promise<string | undefined> {
  if (!path) {
    return undefined
  }
  try {
    const { size, mtimeMs } = await stat(path)
    return `${size}:${mtimeMs}`
  } catch {
    return undefined
  }
}
