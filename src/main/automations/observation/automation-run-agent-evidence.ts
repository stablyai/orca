import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { ParsedAgentStatusPayload } from '#shared/agent-status/contracts/agent-status-types'
import { mainAgentDoneAt } from '#shared/agent-status/lifecycle/main-agent-status'
import { agentVerdictDisplayMark } from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import { tuiAgentDisplayName } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { providerDetailLine } from '#shared/agent-session/requests/structured-agent-session-turn-failure'
import {
  describeTerminalExitCause,
  type TerminalExitCause
} from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import {
  automationRunFailure,
  automationRunProviderDetail,
  type AutomationRunFailure
} from '#shared/automations/history/automation-run-failure-copy'
import {
  isTurnFinishedRow,
  judgeIdleAgentTurn,
  turnDoneAt,
  turnInterrupted,
  type AgentTurnStatusRow
} from '../../runtime/agent-state-rules/agent-turn-idle-verdict'
import type { RunAgentShellReturn } from './run-agent-shell-return'
import type { TerminalLimitSwitchOutcome } from '../../runtime/terminal/recovery/terminal-usage-limit'
import { isLimitSwitchContinued } from '../../runtime/terminal/recovery/terminal-outcome-tracking'
import { classifyClaudeTerminalAuthFailure } from '../../claude/structured/journal/claude-auth-error-classification'

type AutomationRunStatusRow = AgentTurnStatusRow &
  Partial<
    Pick<
      ParsedAgentStatusPayload,
      | 'agentType'
      | 'mainAgent'
      | 'lastAssistantMessage'
      | 'lastAssistantMessageIsToolOutput'
      | 'prompt'
    >
  > &
  Partial<Pick<AgentStatusIpcPayload, 'agentEnded' | 'turnEndedAt'>>

function isEndedFinishedTurnRow(row: AutomationRunStatusRow): boolean {
  return (
    row.providerSessionOnly === true &&
    row.agentEnded === true &&
    !row.sessionBoundary &&
    (row.mainAgent?.state === 'done' ||
      Boolean(row.lastAssistantMessage) ||
      Boolean(row.prompt) ||
      row.turnEndedAt !== undefined)
  )
}

function runRowTurnDoneAt(row: AutomationRunStatusRow): number | undefined {
  return isEndedFinishedTurnRow(row)
    ? turnDoneAt({ ...row, providerSessionOnly: false })
    : turnDoneAt(row)
}

function isRunRowTurnDoneSince(row: AutomationRunStatusRow, sentAt: number): boolean {
  const doneAt = runRowTurnDoneAt(row)
  return doneAt !== undefined && doneAt >= sentAt
}

export type AutomationRunAgentEvidence = {
  getAgentStatusRowsForPane(paneKey: string): readonly AutomationRunStatusRow[]
  /** The lead's full final reply for that finished turn; rows carry only a capped preview. */
  getAcceptedReply(paneKey: string, leadTurnKey: number): string | undefined
  /** Calls back synchronously on every status row change, including the clear when an agent exits. */
  subscribeStatusChanges(listener: (paneKey: string) => void): () => void
  /** How automatic account switching handled the turn that ended then; null when it did not try. */
  awaitLimitSwitch?(
    paneKey: string,
    turnEndedAt: number
  ): Promise<TerminalLimitSwitchOutcome> | null
  /** Executable aliases used to distinguish a launch refusal from ordinary output. */
  agentCommandsForRun(run: AutomationRun): readonly string[]
  /** How the agent left the run's terminal at a shell prompt; null while it may still be there. */
  readShellReturn?(run: AutomationRun, handle: string): Promise<RunAgentShellReturn | null>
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
  const sentAt = run.dispatchedAt ?? runStartedAt
  const rows = run.terminalPaneKey ? evidence.getAgentStatusRowsForPane(run.terminalPaneKey) : []
  const liveRows = rows.filter((row) => !row.providerSessionOnly)
  const endedDone = rows.filter(
    (row) => isEndedFinishedTurnRow(row) && isRunRowTurnDoneSince(row, sentAt)
  )
  if (endedDone.length > 0 && liveRows.every(isTurnFinishedRow)) {
    return endedDone.some(turnInterrupted)
      ? { kind: 'failed', ...automationRunFailure('agentInterrupted') }
      : { kind: 'completed' }
  }
  const verdict = judgeIdleAgentTurn(
    {
      rows,
      // Ignore completion evidence from before this run’s prompt.
      sentAt,
      agentStartedAt: runStartedAt,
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
  const rows = run.terminalPaneKey ? evidence.getAgentStatusRowsForPane(run.terminalPaneKey) : []
  const liveRows = rows.filter((row) => !row.providerSessionOnly)
  const done = rows.filter((row) => isRunRowTurnDoneSince(row, sentAt))
  if (
    !liveRows.every(isTurnFinishedRow) ||
    !done.some((row) => now - (runRowTurnDoneAt(row) ?? now) >= heldForMs)
  ) {
    return null
  }
  return done.some(turnInterrupted)
    ? { kind: 'failed', ...automationRunFailure('agentInterrupted') }
    : { kind: 'completed' }
}

export type RunAgentReply = { text: string; truncated: boolean }

/** This run's latest finished turn: whether it was cut off, and what the agent answered. */
export type RunAgentTurn = {
  doneAt: number
  interrupted: boolean
  reply: RunAgentReply | null
  needsSignIn?: true
  /** The turn ended on an error, as the sidebar's Failed mark reads it. */
  failure?: AutomationRunFailure
}

/** A run watched with its agent's status evidence; `turn` is its latest captured finished turn. */
export type JudgedRun = {
  evidence: AutomationRunAgentEvidence
  run: AutomationRun
  turn: () => RunAgentTurn | null
}

function turnFailure(row: AutomationRunStatusRow): AutomationRunFailure {
  const failure = automationRunFailure('agentStoppedOnError', {
    agent: tuiAgentDisplayName(row.agentType ?? '') ?? 'Agent'
  })
  const reported = row.mainAgent?.failure
  const detail = providerDetailLine(reported?.message?.trim() || reported?.error || '')
  return { ...failure, ...automationRunProviderDetail(detail, [failure.error]) }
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
    .filter((entry) => isRunRowTurnDoneSince(entry, sentAt))
    .toSorted((left, right) => (runRowTurnDoneAt(right) ?? 0) - (runRowTurnDoneAt(left) ?? 0))[0]
  const doneAt = row && runRowTurnDoneAt(row)
  if (!paneKey || !row || doneAt === undefined) {
    return null
  }
  const turn: RunAgentTurn = { doneAt, interrupted: turnInterrupted(row), reply: null }
  // Terminal text can quote Claude's sign-in screen in a successful run.
  if (
    !turn.interrupted &&
    row.agentType === 'claude' &&
    row.mainAgent?.outcome === 'failure' &&
    classifyClaudeTerminalAuthFailure(row.mainAgent.failure) === 'signedOut'
  ) {
    turn.needsSignIn = true
  } else if (!turn.interrupted && agentVerdictDisplayMark(row) === 'failed') {
    turn.failure = turnFailure(row)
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
  const turn = (): RunAgentTurn | null => {
    const current = runAgentTurn(evidence, run, runStartedAt)
    if (current && (!latest || current.doneAt >= latest.doneAt)) {
      latest = current
    }
    return latest
  }
  const stop = evidence.subscribeStatusChanges((paneKey) => {
    if (paneKey === run.terminalPaneKey) {
      turn()
    }
  })
  return { evidence, run, turn, stop }
}

/** When the failed turn ended, if automatic account switching goes on with its work; else null. */
export async function failedTurnContinuedFrom(
  judged: JudgedRun,
  signal: AbortSignal
): Promise<number | null> {
  const turn = judged.turn()
  const paneKey = judged.run.terminalPaneKey
  const switching =
    paneKey && (turn?.failure || turn?.needsSignIn) && !signal.aborted
      ? judged.evidence.awaitLimitSwitch?.(paneKey, turn.doneAt)
      : null
  if (!turn || !switching) {
    return null
  }
  const switched = await switching
  // A quit leaves the run to the next start instead of closing it on a switch it cut off.
  signal.throwIfAborted()
  // A superseding turn may be the user's own, so only the switch's continuation is still this run.
  return isLimitSwitchContinued(switched) ? turn.doneAt : null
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

export type ShellReturnWatch = {
  /** The run's verdict once the agent has been gone for the hold; at most one read per hold. */
  settle(): Promise<Exclude<IdleRunVerdict, { kind: 'wait' }> | null>
  /** Whether the agent looks failed, held or not. */
  looksFailed(): Promise<boolean>
}

/** Two reads a hold apart must agree, so a prompt between commands or restarts settles nothing. */
export function watchShellReturn(
  judged: JudgedRun,
  handle: string,
  heldForMs: number
): ShellReturnWatch {
  let seen: RunAgentShellReturn | null = null
  let seenSince = 0
  let readAt = -Infinity
  const read = async (): Promise<void> => {
    const current =
      (await judged.evidence.readShellReturn?.(judged.run, handle).catch(() => null)) ?? null
    // After the read: one that outlasts the hold (a computer that slept) is still a single read.
    readAt = Date.now()
    if (current !== seen) {
      seen = current
      seenSince = readAt
    }
  }
  return {
    looksFailed: async () => {
      // Once failed, `settle` alone reads again: a read here would keep restarting its hold.
      if (seen !== 'failed') {
        await read()
      }
      return seen === 'failed'
    },
    settle: async () => {
      if (Date.now() - readAt < heldForMs) {
        return null
      }
      await read()
      if (seen === null || Date.now() - seenSince < heldForMs) {
        return null
      }
      const turn = judged.turn()
      if (turn?.interrupted) {
        return { kind: 'failed', ...automationRunFailure('agentInterrupted') }
      }
      if (turn) {
        return { kind: 'completed' }
      }
      return seen === 'failed'
        ? { kind: 'failed', ...automationRunFailure('agentNoCompletion') }
        : null
    }
  }
}
