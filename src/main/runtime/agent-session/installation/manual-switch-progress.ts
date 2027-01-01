import type { OrcaRuntimeService as Runtime } from '../../orca-runtime'
import type { Provider } from './manual-switch-selection'
import { trackAccountSessionMove } from '../../../telemetry/automatic-account-switch-telemetry'
import type { ManualPaneMove } from '../../session-lifecycle/projection/manual-pane-move'
import type { StructuredAgentSessionHost as Host } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'

export type Reason =
  | 'account-busy'
  | 'changed'
  | 'busy'
  | 'read-failed'
  | 'not-moved'
  | 'stopped'
  | 'unconfirmed'
type Selection = { provider: Provider; accountId: string | null }
type Progress = Selection & {
  owner: string
  done: boolean
  skipped: Partial<Record<Reason, number>>
}

const reports = new WeakMap<Runtime, Map<string, Progress>>()

export function beginProgress(
  runtime: Runtime,
  owner: string,
  selection: Selection,
  id: string,
  count: number
) {
  const entries = reports.get(runtime) ?? new Map<string, Progress>()
  reports.set(runtime, entries)
  const report: Progress = {
    provider: selection.provider,
    accountId: selection.accountId,
    owner,
    done: false,
    skipped: {}
  }
  entries.set(id, report)
  const skip = (reason: Reason, n = 1) => {
    report.skipped[reason] = (report.skipped[reason] ?? 0) + n
  }
  const { provider } = selection
  const offered = count
  let [moved, gone] = [0, 0]
  trackAccountSessionMove({ provider, stage: 'accepted', offered })
  return {
    checked(outcome: Reason | 'moved' | 'gone') {
      count--
      if (outcome === 'moved') {
        moved++
      } else if (outcome === 'gone') {
        gone++
      } else {
        skip(outcome)
      }
    },
    finish() {
      if (count > 0) {
        skip('changed', count)
      }
      report.done = true
      const { 'account-busy': account_busy = 0, 'read-failed': read_failed = 0 } = report.skipped
      const { 'not-moved': not_moved = 0, changed = 0, busy = 0 } = report.skipped
      const { stopped = 0, unconfirmed = 0 } = report.skipped
      const rest = { account_busy, changed, busy, read_failed, not_moved, stopped, unconfirmed }
      trackAccountSessionMove({ provider, stage: 'finished', offered, moved, gone, ...rest })
      setTimeout(() => entries.delete(id), 300_000).unref()
    }
  }
}

export function progress(
  runtime: Runtime,
  owner: string | undefined,
  selection: Selection,
  id: string
) {
  const report = reports.get(runtime)?.get(id)
  if (
    !report ||
    report.owner !== owner ||
    report.provider !== selection.provider ||
    report.accountId !== selection.accountId
  ) {
    return { action: 'none' } as const
  }
  return { action: 'progress', done: report.done, skipped: { ...report.skipped } } as const
}

/** A limited terminal's move says only why it ended; these end it after its agent was stopped. */
export function paneFailure(reason: string | null): Reason {
  if (reason === 'create_failed' || reason === 'wrong_successor') {
    return 'stopped'
  }
  if (reason === 'stop_failed' || reason === 'error') {
    return 'unconfirmed'
  }
  if (reason === 'busy' || reason === 'turn_started' || reason === 'resume_in_progress') {
    return 'busy'
  }
  if (reason === 'superseded' || reason === 'not_eligible' || reason === 'shared_session') {
    return 'changed'
  }
  return 'not-moved'
}

export function paneMoveFailure(
  move: Awaited<ReturnType<ManualPaneMove['move']>>
): Reason | undefined {
  if (move.prompt === 'unconfirmed') {
    return 'unconfirmed'
  }
  // Its interrupted work was not told to go on, so it ended whatever account it is on.
  if (move.stage === 'stopped' || move.prompt === 'refused' || move.reason === 'agent_exited') {
    return 'stopped'
  }
  if (move.stage === 'stop_failed') {
    return move.stillRunning ? 'not-moved' : 'stopped'
  }
  if (move.stage !== 'moved' || move.keptOldAccount) {
    const reason = paneFailure(move.reason)
    return reason === 'stopped' || reason === 'unconfirmed' ? 'not-moved' : reason
  }
  return move.reason === 'worker_not_bound' || move.reason === 'agent_not_ready'
    ? 'unconfirmed'
    : undefined
}

export function chatMoveFailure(
  result: Awaited<ReturnType<Host['moveAccount']>>
): Reason | undefined {
  switch (result.outcome) {
    case 'interrupted-without-resume':
      return result.exitProven ? 'stopped' : 'unconfirmed'
    case 'interrupted-unconfirmed':
      return 'unconfirmed'
    case 'superseded':
      return 'changed'
    case 'refused':
    case 'failed':
      return 'not-moved'
    case 'assigned':
    case 'continued':
      return undefined
  }
}
