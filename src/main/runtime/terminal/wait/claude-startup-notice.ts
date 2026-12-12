import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalWait } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  canDismissStartupNotice,
  dismissStartupNotices,
  type AntigravityAnnouncementDismissRuntime
} from './antigravity-announcement-dismiss'

const CLAUDE_AGENTS: ReadonlySet<TuiAgent> = new Set(['claude', 'claude-agent-teams'])

// Claude's one-time notices (e.g. "Autocompact now defaults to 400k tokens") draw a menu above the composer
// with this footer; Esc closes one unchanged, while a brief's Enter would pick its first option.
const NOTICE_FOOTER = /to choose\s*·\s*esc to close/i

export function hasClaudeStartupNotice(screenLines: readonly string[]): boolean {
  return screenLines.some((line) => NOTICE_FOOTER.test(line))
}

/** A Claude worker's readiness, past any one-time notice Claude shows on its first screen. */
export async function waitPastClaudeStartupNotices(
  runtime: Partial<AntigravityAnnouncementDismissRuntime>,
  handle: string,
  agent: TuiAgent,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  wait: (remainingMs: number) => Promise<RuntimeTerminalWait>
): Promise<RuntimeTerminalWait> {
  const deadline = Date.now() + timeoutMs
  const result = await wait(timeoutMs)
  if (!CLAUDE_AGENTS.has(agent) || !canDismissStartupNotice(runtime)) {
    return result
  }
  return dismissStartupNotices({
    runtime,
    handle,
    ptyId: ptyIdOrNull(runtime, handle),
    initialResult: result,
    deadline,
    signal,
    waitAgain: wait,
    agent,
    shows: hasClaudeStartupNotice,
    // Each re-wait is checked against the screen again; only a notice-free screen ends the loop.
    settled: () => false
  })
}

/** Only narrows the shell check and repaint wait; a pane whose PTY can't be named is still read. */
function ptyIdOrNull(runtime: Partial<AntigravityAnnouncementDismissRuntime>, handle: string) {
  try {
    return runtime.getTerminalPtyIdForHandle?.(handle) ?? null
  } catch {
    return null
  }
}
