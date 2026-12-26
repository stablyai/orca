import type { OrcaRuntimeService as Runtime } from '../../orca-runtime'
import type { Provider } from './manual-switch-selection'
import { trackAccountSessionMove } from '../../../telemetry/automatic-account-switch-telemetry'

export type Reason = 'account-busy' | 'changed' | 'busy' | 'read-failed' | 'unconfirmed' | 'failed'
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
      const { changed = 0, busy = 0, unconfirmed = 0, failed = 0 } = report.skipped
      const stayed = { account_busy, changed, busy, read_failed, unconfirmed, failed }
      trackAccountSessionMove({ provider, stage: 'finished', offered, moved, gone, ...stayed })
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

export function paneFailure(reason: string | null): Reason {
  if (reason === 'busy' || reason === 'turn_started' || reason === 'resume_in_progress') {
    return 'busy'
  }
  if (reason === 'superseded' || reason === 'not_eligible' || reason === 'shared_session') {
    return 'changed'
  }
  return 'failed'
}

export function moveFailure(result: unknown): Reason | undefined {
  if (result === 'busy' || result === 'changed' || result === 'unconfirmed') {
    return result
  }
  if (result === 'superseded') {
    return 'changed'
  }
  if (result === 'may have continued' || result === 'interrupted-without-resume') {
    return 'unconfirmed'
  }
  if (result === 'failed' || result === 'refused') {
    return 'failed'
  }
  return undefined
}
