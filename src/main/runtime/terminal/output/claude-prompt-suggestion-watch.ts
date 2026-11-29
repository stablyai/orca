import { readClaudeComposerSuggestion } from '#shared/terminal/input/claude-composer-suggestion'
import type { PtyHostPart } from '../lifecycle/pty-host-part'
import type { HeadlessScreensPart } from './headless-screens-part'
import type { TerminalOutputPart } from './terminal-output-part'

// Claude paints a suggestion in a frame or two; one read once output pauses sees the settled box.
const SETTLE_MS = 120

type SuggestionWatchRuntime = {
  readonly parts: {
    readonly output: Pick<TerminalOutputPart, 'subscribeToTerminalData'>
    readonly ptyHost: Pick<PtyHostPart, 'subscribeToPtyExit'>
    readonly screens: Pick<
      HeadlessScreensPart,
      'headlessTerminals' | 'terminalScreens' | 'subscribeToScreenSeeded'
    >
  }
}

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
  const { output, ptyHost, screens } = runtime.parts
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
    // Once the model has applied what the PTY sent, read the box as the TUI painted it.
    void Promise.resolve(screens.headlessTerminals.get(ptyId)?.writeChain).then(() => {
      // Output since this read began withdrew it and scheduled a newer one.
      if (stopped || timer) {
        return
      }
      const context = screens.terminalScreens.caughtUpModel(ptyId)?.emulator.getCursorLineContext()
      const text = readClaudeComposerSuggestion(context)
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
  releases.push(output.subscribeToTerminalData(ptyId, settle))
  // A restored snapshot changes the screen with no output after it, while Claude may sit waiting.
  releases.push(screens.subscribeToScreenSeeded(ptyId, settle))
  // An exited PTY answers at once, so every listener above must already be releasable.
  releases.push(
    ptyHost.subscribeToPtyExit(ptyId, () => {
      stop()
      out.end()
    })
  )
  if (!stopped) {
    read()
  }
  return stop
}
