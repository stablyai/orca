import type { OrcaRuntimeService } from '../../orca-runtime'
import { readClaudeComposerSuggestion } from '../../../../shared/terminal/input/claude-composer-suggestion'

// Claude paints a suggestion in a frame or two; one read once output pauses sees the settled box.
const SETTLE_MS = 120

type SuggestionWatchRuntime = Pick<
  OrcaRuntimeService,
  | 'subscribeToTerminalData'
  | 'subscribeToPtyExit'
  | 'subscribeToScreenSeeded'
  | 'whenScreenModelApplied'
  | 'readCaughtUpCursorLineContext'
>

/**
 * Publishes Claude's suggested next prompt in a pane whenever it changes, read from the host's own
 * screen model once it has caught up with the PTY. Output withdraws a published suggestion at once,
 * since the screen may no longer show it; it returns once the screen settles on it again.
 * Ends when that PTY exits, at once for none; returns what stops it.
 */
export function watchClaudePromptSuggestion(
  runtime: SuggestionWatchRuntime,
  ptyId: string | null | undefined,
  out: { publish: (text: string | null) => void; end: () => void }
): () => void {
  if (!ptyId) {
    out.end()
    return () => {}
  }
  let published: string | null | undefined
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  const releases: (() => void)[] = []
  const stop = (): void => {
    if (stopped) {
      return
    }
    stopped = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    for (const release of releases) {
      release()
    }
  }
  const read = (): void => {
    timer = null
    void runtime.whenScreenModelApplied(ptyId).then(() => {
      // Output since this read began withdrew it and scheduled a newer one.
      if (stopped || timer) {
        return
      }
      const text = readClaudeComposerSuggestion(runtime.readCaughtUpCursorLineContext(ptyId))
      if (text !== published) {
        published = text
        out.publish(text)
      }
    })
  }
  const settle = (): void => {
    if (published) {
      published = null
      out.publish(null)
    }
    if (timer) {
      clearTimeout(timer)
    }
    timer = setTimeout(read, SETTLE_MS)
  }
  releases.push(runtime.subscribeToTerminalData(ptyId, settle))
  // A restored snapshot changes the screen with no output after it, while Claude may sit waiting.
  releases.push(runtime.subscribeToScreenSeeded(ptyId, settle))
  // An exited PTY answers at once, so every listener above must already be releasable.
  releases.push(
    runtime.subscribeToPtyExit(ptyId, () => {
      stop()
      out.end()
    })
  )
  if (!stopped) {
    read()
  }
  return stop
}
