import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { ParsedAgentStatusPayload } from '../../../shared/agent-status/contracts/agent-status-types'
import { mainAgentDoneAt } from '../../../shared/agent-status/lifecycle/main-agent-status'
import {
  describeTerminalExitCause,
  type TerminalExitCause
} from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import {
  automationRunFailure,
  type AutomationRunFailure
} from '../../../shared/automations/history/automation-run-failure-copy'
import {
  isTurnDoneSince,
  isTurnFinishedRow,
  judgeIdleAgentTurn,
  turnDoneAt,
  turnInterrupted,
  type AgentTurnStatusRow
} from '../../runtime/agent-state-rules/agent-turn-idle-verdict'

type AutomationRunStatusRow = AgentTurnStatusRow &
  Partial<
    Pick<
      ParsedAgentStatusPayload,
      'agentType' | 'mainAgent' | 'lastAssistantMessage' | 'lastAssistantMessageIsToolOutput'
    >
  >

export type AutomationRunAgentEvidence = {
  getAgentStatusRowsForPane(paneKey: string): readonly AutomationRunStatusRow[]
  /** The lead's full final reply for that finished turn; rows carry only a capped preview. */
  getAcceptedReply(paneKey: string, leadTurnKey: number): string | undefined
  /** Calls back synchronously on every status row change, including the clear when an agent exits. */
  subscribeStatusChanges(listener: (paneKey: string) => void): () => void
  /** Executable aliases used to distinguish a launch refusal from ordinary output. */
  agentCommandsForRun(run: AutomationRun): readonly string[]
}

export type IdleRunVerdict =
  | { kind: 'completed' }
  | ({ kind: 'failed' } & AutomationRunFailure)
  /** An idle shell that may not have started the agent yet. */
  | { kind: 'wait' }

export function judgeIdleRun(
  evidence: AutomationRunAgentEvidence,
  run: AutomationRun,
  tail: readonly string[],
  runStartedAt: number,
  now: number
): IdleRunVerdict {
  const verdict = judgeIdleAgentTurn(
    {
      rows: run.terminalPaneKey ? evidence.getAgentStatusRowsForPane(run.terminalPaneKey) : [],
      // Ignore completion evidence from before this run’s prompt.
      sentAt: run.dispatchedAt ?? runStartedAt,
      tail,
      readAgentCommands: () => evidence.agentCommandsForRun(run)
    },
    now
  )
  if (verdict.kind === 'failed') {
    return {
      kind: 'failed',
      ...automationRunFailure('agentCommandMissing', {
        missingCommandLine: verdict.missingCommandLine
      })
    }
  }
  if (verdict.kind === 'completed' && verdict.interrupted) {
    return { kind: 'failed', ...automationRunFailure('agentInterrupted') }
  }
  return verdict.kind === 'completed' ? { kind: 'completed' } : verdict
}

/** The run's verdict once the agent reported its turn done at least `heldForMs` ago and no row of its pane says otherwise; null until then. Decided from one read of the rows, so a row cleared afterwards cannot change it. */
export function judgeHeldRunTurn(
  evidence: AutomationRunAgentEvidence,
  run: AutomationRun,
  runStartedAt: number,
  now: number,
  heldForMs: number
): Exclude<IdleRunVerdict, { kind: 'wait' }> | null {
  const sentAt = run.dispatchedAt ?? runStartedAt
  const rows = (
    run.terminalPaneKey ? evidence.getAgentStatusRowsForPane(run.terminalPaneKey) : []
  ).filter((row) => !row.providerSessionOnly)
  const done = rows.filter((row) => isTurnDoneSince(row, sentAt))
  if (
    !rows.every(isTurnFinishedRow) ||
    !done.some((row) => now - (turnDoneAt(row) ?? now) >= heldForMs)
  ) {
    return null
  }
  return done.some(turnInterrupted)
    ? { kind: 'failed', ...automationRunFailure('agentInterrupted') }
    : { kind: 'completed' }
}

export type RunAgentReply = { text: string; truncated: boolean }

/** This run's latest finished turn: whether it was cut off, and what the agent answered. */
export type RunAgentTurn = { interrupted: boolean; reply: RunAgentReply | null; needsSignIn?: true }

const CLAUDE_LOGIN_ERROR =
  /^(?:Login reached its time limit|Not logged in) \u00b7 Please run \/login$/

/** A run watched with its agent's status evidence; `turn` is its latest captured finished turn. */
export type JudgedRun = {
  evidence: AutomationRunAgentEvidence
  run: AutomationRun
  turn: () => RunAgentTurn | null
}

// A quoted error is still a valid reply. Only fall back to the terminal if no turn was reported.
export function endsAtClaudeLogin(judged: JudgedRun, tail: readonly string[]): boolean {
  const end = tail.findLastIndex((line) => line.trim().length > 0)
  if (end < 1 || tail[end].trim() !== 'Not logged in · run /login') {
    return false
  }
  const message = tail[end - 1].trim()
  return (
    message.startsWith('⏺ ') &&
    CLAUDE_LOGIN_ERROR.test(message.slice(2)) &&
    judged.evidence.agentCommandsForRun(judged.run).includes('claude')
  )
}

/** The run's latest finished turn. Its reply is the full accepted one, else the status preview,
 *  which the status cap may have cut by an amount its length cannot show. */
export function runAgentTurn(
  evidence: AutomationRunAgentEvidence,
  run: AutomationRun,
  runStartedAt: number
): RunAgentTurn | null {
  const paneKey = run.terminalPaneKey
  const sentAt = run.dispatchedAt ?? runStartedAt
  const row = (paneKey ? evidence.getAgentStatusRowsForPane(paneKey) : [])
    .filter((entry) => isTurnDoneSince(entry, sentAt))
    .toSorted((left, right) => (turnDoneAt(right) ?? 0) - (turnDoneAt(left) ?? 0))[0]
  if (!paneKey || !row) {
    return null
  }
  const turn: RunAgentTurn = { interrupted: turnInterrupted(row), reply: null }
  if (
    row.agentType === 'claude' &&
    row.mainAgent?.outcome === 'failure' &&
    row.mainAgent.failure?.error === 'authentication_failed' &&
    CLAUDE_LOGIN_ERROR.test(row.mainAgent.failure.message?.trim() ?? '')
  ) {
    turn.needsSignIn = true
  }
  const leadTurnKey = mainAgentDoneAt(row)
  const accepted =
    leadTurnKey === undefined ? undefined : evidence.getAcceptedReply(paneKey, leadTurnKey)
  if (accepted?.trim()) {
    turn.reply = { text: accepted, truncated: false }
  } else if (!row.lastAssistantMessageIsToolOutput && row.lastAssistantMessage?.trim()) {
    turn.reply = { text: row.lastAssistantMessage, truncated: true }
  }
  return turn
}

/** Holds this run's latest finished turn as its status changes, so the clear when the agent exits
 *  cannot erase it before the run settles. */
export function captureRunAgentTurn(
  evidence: AutomationRunAgentEvidence,
  run: AutomationRun,
  runStartedAt: number
): JudgedRun & { stop: () => void } {
  let latest = runAgentTurn(evidence, run, runStartedAt)
  const stop = evidence.subscribeStatusChanges((paneKey) => {
    if (paneKey === run.terminalPaneKey) {
      latest = runAgentTurn(evidence, run, runStartedAt) ?? latest
    }
  })
  return { evidence, run, turn: () => runAgentTurn(evidence, run, runStartedAt) ?? latest, stop }
}

/** A proven agent exit's verdict: exit 0 completes the run unless its latest turn was cut off. */
export function judgeRunExit(
  exit: TerminalExitCause,
  judged: JudgedRun | null
): Exclude<IdleRunVerdict, { kind: 'wait' }> {
  if (judged?.turn()?.interrupted) {
    return { kind: 'failed', ...automationRunFailure('agentInterrupted') }
  }
  return exit.kind === 'exited' && exit.exitCode === 0
    ? { kind: 'completed' }
    : { kind: 'failed', error: `${describeTerminalExitCause(exit)}.` }
}
