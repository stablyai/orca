import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalWait } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  canDismissStartupNotice,
  dismissStartupNotices,
  waitForOutputOrDelay,
  type AntigravityAnnouncementDismissRuntime
} from './antigravity-announcement-dismiss'

const CLAUDE_AGENTS: ReadonlySet<TuiAgent> = new Set(['claude', 'claude-agent-teams'])

// Any Claude menu or dialog names its keys in a footer; the idle composer screen has none.
const CHOICE_FOOTER =
  /to choose|to select|to navigate|enter to confirm|esc to (?:cancel|close|go back|exit)/i
// Trust, permission and bypass-mode screens ask to confirm or cancel: Orca never answers those.
const CONFIRM_OR_CANCEL = /confirm|cancel/i
const ESC_TO_CLOSE = /esc to close/i
const RULE = /^\s*\u2500{8,}\s*$/
// The composer's prompt sits at column 0 between two rules; menus indent their `\u276f` options.
const COMPOSER_PROMPT = /^[\u276f>](?:[\s\u00a0].*)?$/
const NOT_DRAWN_RECHECK_MS = 500

/** A one-time notice (e.g. "Autocompact now defaults to 400k tokens") whose only footer offers
 *  "Esc to close", which closes it unchanged; never a screen that asks to confirm or cancel. */
export function hasClaudeStartupNotice(screenLines: readonly string[]): boolean {
  const footers = screenLines.filter((line) => CHOICE_FOOTER.test(line))
  return (
    footers.length > 0 &&
    footers.every((line) => ESC_TO_CLOSE.test(line) && !CONFIRM_OR_CANCEL.test(line))
  )
}

/** Claude's own input prompt, with no menu or dialog anywhere on screen. */
export function showsClaudeComposer(screenLines: readonly string[]): boolean {
  if (screenLines.some((line) => CHOICE_FOOTER.test(line))) {
    return false
  }
  return screenLines.some(
    (line, index) =>
      COMPOSER_PROMPT.test(line) &&
      RULE.test(screenLines[index - 1] ?? '') &&
      RULE.test(screenLines[index + 1] ?? '')
  )
}

/** A Claude worker's readiness, past any one-time notice, and only on a screen that shows Claude's
 *  prompt: a brief typed into any other screen would answer it, as Enter picking a menu option. */
export async function waitPastClaudeStartupNotices(
  runtime: Partial<AntigravityAnnouncementDismissRuntime>,
  handle: string,
  agent: TuiAgent,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  wait: (remainingMs: number) => Promise<RuntimeTerminalWait>
): Promise<RuntimeTerminalWait> {
  const deadline = Date.now() + timeoutMs
  let result = await wait(timeoutMs)
  if (!CLAUDE_AGENTS.has(agent) || !canDismissStartupNotice(runtime)) {
    return result
  }
  const ptyId = ptyIdOrNull(runtime, handle)
  for (;;) {
    const ready = await dismissStartupNotices({
      runtime,
      handle,
      ptyId,
      initialResult: result,
      deadline,
      signal,
      waitAgain: wait,
      agent,
      shows: hasClaudeStartupNotice,
      // Each re-wait is checked against the screen again; only a notice-free screen ends the loop.
      settled: () => false
    })
    if (!ready.satisfied) {
      return ready
    }
    const screen = await Promise.resolve()
      .then(() => runtime.readTerminal(handle, { screen: true }))
      .catch(() => null)
    // Only a rendered screen shows what is up now; a stream tail still holds closed dialogs' rows.
    if (!screen || screen.source !== 'screen' || showsClaudeComposer(screen.tail)) {
      return ready
    }
    const drawn = hasClaudeDrawn(screen.tail)
    // Why wait: a slow host (a cold pool pod) still shows only the launch line after idle settles.
    if (drawn || !(await waitForClaudeToDraw(runtime, ptyId, deadline, signal))) {
      throw new Error(
        drawn
          ? `Claude shows a screen that is not its prompt, so Orca did not type the brief. Answer or close it in the terminal, then start the worker again. The screen ends with:\n${excerpt(screen.tail)}`
          : `Claude did not draw its prompt in time, so Orca did not type the brief. The screen ends with:\n${excerpt(screen.tail)}`
      )
    }
    result = await wait(deadline - Date.now())
  }
}

/** Any Claude screen draws a rule or a key footer; the launch line and a blank pane have neither. */
function hasClaudeDrawn(screenLines: readonly string[]): boolean {
  return screenLines.some((line) => RULE.test(line) || CHOICE_FOOTER.test(line))
}

async function waitForClaudeToDraw(
  runtime: AntigravityAnnouncementDismissRuntime,
  ptyId: string | null,
  deadline: number,
  signal: AbortSignal | undefined
): Promise<boolean> {
  const remainingMs = deadline - Date.now()
  if (signal?.aborted || remainingMs <= 0) {
    return false
  }
  await waitForOutputOrDelay(runtime, ptyId, Math.min(NOT_DRAWN_RECHECK_MS, remainingMs), signal)
    .done
  return !signal?.aborted && deadline - Date.now() > 0
}

function excerpt(lines: readonly string[]): string {
  return lines
    .filter((line) => line.trim() !== '')
    .slice(-12)
    .join('\n')
}

/** Only narrows the shell check and repaint wait; a pane whose PTY can't be named is still read. */
function ptyIdOrNull(runtime: Partial<AntigravityAnnouncementDismissRuntime>, handle: string) {
  try {
    return runtime.getTerminalPtyIdForHandle?.(handle) ?? null
  } catch {
    return null
  }
}
