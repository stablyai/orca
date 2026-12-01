import type { AgentCliUpdateToastItem } from './AgentCliUpdateToastList'
import type { AgentCliUpdateAgent } from '../../../../shared/agent-launch/installation/agent-cli-update'
import type { AgentCliUpdateRow } from '../status-bar/updates/AgentCliUpdateList'
import {
  agentCliUpdatePastFailedAttempt,
  type AgentCliUpdateHost
} from '../../../../shared/agent-launch/installation/agent-cli-update-runs'
import {
  getRuntimeEnvironmentRegistration,
  type RuntimeEnvironmentRegistration
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'

/** One CLI the card started updating, with the versions it showed. */
export type RunTarget = {
  hostKey: string
  /** The host heading the offer showed; null when it showed none. */
  hostLabel: string | null
  agent: AgentCliUpdateAgent
  from: string
  to: string
  attempt?: number
  registration?: RuntimeEnvironmentRegistration
}
export type TargetPhase =
  | 'queued'
  | 'running'
  | 'failed'
  | 'done'
  | 'blocked'
  | 'unknown'
  | 'offline'

/** One CLI on one host. */
export function agentCliUpdateRowKey({
  hostKey,
  agent
}: {
  hostKey: string
  agent: AgentCliUpdateAgent
}): string {
  return `${hostKey}\n${agent}`
}

/** Built once per row list, so following a run looks each target up instead of scanning every row. */
export function agentCliUpdateRowsByKey(
  rows: readonly AgentCliUpdateRow[]
): ReadonlyMap<string, AgentCliUpdateRow> {
  return new Map(rows.map((row) => [agentCliUpdateRowKey(row), row]))
}

export function targetPhase(
  target: RunTarget,
  hosts: ReadonlyMap<string, AgentCliUpdateHost>,
  online: (key: string) => boolean
): TargetPhase {
  if (target.hostKey && getRuntimeEnvironmentRegistration(target.hostKey) !== target.registration) {
    return 'offline'
  }
  const run = hosts.get(target.hostKey)?.runs[target.agent]
  if (run?.phase === 'verified' && run.attempt === target.attempt) {
    return 'done'
  }
  if (!online(target.hostKey)) {
    return 'offline'
  }
  if (!run || run.attempt !== target.attempt) {
    return 'unknown'
  }
  switch (run.phase) {
    case 'verified':
      return 'done'
    case 'legacy-complete':
      return 'unknown'
    case 'queued':
      return 'queued'
    case 'running':
      return 'running'
    case 'failed':
      return run.blocked ? 'blocked' : run.unknown ? 'unknown' : 'failed'
  }
}

export function buildAgentCliUpdateToastItems(
  offerRows: readonly AgentCliUpdateRow[],
  targets: readonly RunTarget[],
  phases: readonly TargetPhase[],
  rowsByKey: ReadonlyMap<string, AgentCliUpdateRow>,
  hostLabels: ReadonlyMap<string, string | null>,
  failure: (row: Pick<AgentCliUpdateRow, 'hostKey' | 'agent'>) => () => void
): AgentCliUpdateToastItem[] {
  const sessionKeys = new Set(targets.map(agentCliUpdateRowKey))
  const offerItem = (row: AgentCliUpdateRow): AgentCliUpdateToastItem[] =>
    row.update
      ? [
          {
            key: agentCliUpdateRowKey(row),
            hostKey: row.hostKey,
            hostLabel: hostLabels.get(row.hostKey) ?? null,
            agent: row.agent,
            from: row.update.installedVersion,
            to: row.update.latestVersion,
            status:
              row.run?.phase === 'failed'
                ? row.run.blocked
                  ? 'blocked'
                  : row.run.unknown
                    ? 'unknown'
                    : 'failed'
                : row.run?.phase === 'verified' || row.run?.phase === 'legacy-complete'
                  ? 'idle'
                  : (row.run?.phase ?? 'idle'),
            manualCommand:
              !row.update.runnable && !(row.run?.phase === 'failed' && row.run.blocked)
                ? row.update.command || null
                : null,
            onOpenFailure: failure(row)
          }
        ]
      : []
  return targets.length
    ? [
        ...targets.map((target, index): AgentCliUpdateToastItem => {
          const row = rowsByKey.get(agentCliUpdateRowKey(target))
          const update = row?.update
          // A newer Manual release keeps its Copy beside an attempt whose outcome stays open.
          const manualCommand =
            update?.runnable === false &&
            (phases[index] === 'failed' ||
              (phases[index] === 'unknown' &&
                row?.run?.attempt === target.attempt &&
                agentCliUpdatePastFailedAttempt(row.run, update)))
              ? update.command || null
              : null
          return {
            ...target,
            // The command is for the host's current offer, so its versions are shown with it.
            ...(manualCommand && update
              ? { from: update.installedVersion, to: update.latestVersion }
              : {}),
            key: agentCliUpdateRowKey(target),
            status: phases[index] ?? 'unknown',
            manualCommand,
            onOpenFailure: failure(target)
          }
        }),
        ...offerRows
          .filter((row) => !row.update?.runnable && !sessionKeys.has(agentCliUpdateRowKey(row)))
          .flatMap(offerItem)
      ]
    : offerRows.flatMap(offerItem)
}
