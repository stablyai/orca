import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { compileScreenCondition } from '../../agent-state-rules/agent-state-rule-matchers'
import { hasTerminalCommandPainted, isShellInFront } from '../input/terminal-command-paint-record'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { hasQuietOutput, type TuiIdleVerdict } from './tui-idle-evidence'
import {
  isClaudeRestingAtEmptyComposer,
  isStatuslessClaude,
  runsClaude
} from './claude-mail-composer'
import { isKimiAtEmptyComposer } from './kimi-mail-turn-end'
import { outputClockOf, type TuiIdleEvidenceSource } from './tui-idle-evidence-source'

const BOX_RULE = { regex: '^─{8,}$' }
const ROW_IN_BETWEEN = { optional: { none: [BOX_RULE] } }

/** Command Code's empty composer over its `? for shortcuts` footer; a draft, menu, dialog or the
 *  shortcuts list replaces one or the other. Status and permission-mode rows can sit between them,
 *  and one update notice below. */
const showsEmptyComposer = compileScreenCondition({
  region: 'screen',
  rows: [
    BOX_RULE,
    { regex: '^[❯>] Ask your question\\.\\.\\.$' },
    BOX_RULE,
    ROW_IN_BETWEEN,
    ROW_IN_BETWEEN,
    ROW_IN_BETWEEN,
    { regex: '^\\? for shortcuts(?: |$)' }
  ],
  endsWithinBottom: 2
})

/** Whether only a ready screen can show this agent idle. A shell it exits to can keep that screen, so
 *  mail admission alone reads it, and types only while a fresh foreground read names the agent. */
export function isScreenIdleAgent(agent: TerminalAgent | null): agent is 'command-code' {
  return agent === 'command-code'
}

/** Text only: Command Code repeats its title every 5 s at rest. */
function hasQuietText(pty: RuntimePtyWorktreeRecord, source: TuiIdleEvidenceSource): boolean {
  return hasQuietOutput(
    { lastOutputAt: pty.lastTextOutputAt ?? outputClockOf(source, pty) },
    source.quiescenceMs
  )
}

/** Whether the painted screen stays as it reads now until the pane prints text. */
export function isCommandCodeScreenSettled(
  pty: RuntimePtyWorktreeRecord,
  source: TuiIdleEvidenceSource
): boolean {
  return (
    hasTerminalCommandPainted(pty) &&
    hasQuietText(pty, source) &&
    !!source.readCaughtUpRuledScreen?.(pty.ptyId)
  )
}

/** Not an agent state rule, because waits read those and would settle on a shell under the old screen.
 *  Quiet too: Command Code keeps the same box painted mid-turn under a ticking spinner. */
export function showsQuietCommandCodeComposer(
  pty: RuntimePtyWorktreeRecord,
  source: TuiIdleEvidenceSource
): boolean {
  if (isShellInFront(pty) || !hasTerminalCommandPainted(pty) || !hasQuietText(pty, source)) {
    return false
  }
  const screen = source.readRuledScreen?.(pty.ptyId)
  return !!screen && showsEmptyComposer(screen.lines)
}

/** Where a wait would read the foreground, mail takes Command Code's, Kimi's or a statusless Claude's
 *  composer: it reads the foreground itself before typing. */
export function mailVerdictAtComposer(
  ranked: TuiIdleVerdict,
  pty: RuntimePtyWorktreeRecord,
  agent: TerminalAgent | null,
  source: TuiIdleEvidenceSource
): TuiIdleVerdict {
  if (ranked.kind !== 'pending') {
    return ranked
  }
  const atComposer = runsClaude(agent)
    ? isStatuslessClaude(pty) && isClaudeRestingAtEmptyComposer(pty, source)
    : ranked.quietForeground === 'after-paint' &&
      (isScreenIdleAgent(agent)
        ? showsQuietCommandCodeComposer(pty, source)
        : agent === 'kimi' && isKimiAtEmptyComposer(pty, source))
  return atComposer ? { kind: 'ready-strong' } : ranked
}
