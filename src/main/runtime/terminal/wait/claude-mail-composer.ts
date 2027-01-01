import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { isShellInFront } from '../input/terminal-command-paint-record'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { claudeTurnRunsOnScreen } from './claude-model-wait-screen'
import { hasQuietOutput } from './tui-idle-evidence'
import { outputClockOf, type TuiIdleEvidenceSource } from './tui-idle-evidence-source'

type ClaudeRestSource = Pick<
  TuiIdleEvidenceSource,
  | 'getHookTurn'
  | 'getOutputClockAt'
  | 'hasEmptyInputComposer'
  | 'quiescenceMs'
  | 'readCaughtUpRuledScreen'
>

/** Agent Teams runs Claude itself. */
export function runsClaude(agent: TerminalAgent | null): agent is 'claude' | 'claude-agent-teams' {
  return agent === 'claude' || agent === 'claude-agent-teams'
}

/** With CLAUDE_CODE_DISABLE_TERMINAL_TITLE Claude sends neither a title nor OSC 7501, so its hook says
 *  whether it rests, at any age: a long tool call reports nothing until it ends. Without a hook turn the
 *  output must be quiet and the screen show no turn: with reduced motion, a Claude that waits for its
 *  model prints nothing. */
export function isClaudeRestingAtEmptyComposer(
  pty: RuntimePtyWorktreeRecord,
  source: ClaudeRestSource
): boolean {
  if (isShellInFront(pty)) {
    return false
  }
  const turn = source.getHookTurn?.(pty.ptyId, 'claude', { ignoreStaleness: true })
  const rests = turn
    ? turn.state === 'done' && !turn.taskWakeupPending
    : hasQuietOutput({ lastOutputAt: outputClockOf(source, pty) }, source.quiescenceMs) &&
      !claudeTurnRunsOnScreen(source.readCaughtUpRuledScreen?.(pty.ptyId)?.lines ?? [])
  return rests && source.hasEmptyInputComposer?.(pty.ptyId) === true
}

/** A Claude with a status of its own keeps the usual ranking. */
export function isStatuslessClaude(
  pty: Pick<RuntimePtyWorktreeRecord, 'lastAgentStatus' | 'screenIdleAgent'>
): boolean {
  return pty.lastAgentStatus === null || pty.screenIdleAgent === 'claude'
}
