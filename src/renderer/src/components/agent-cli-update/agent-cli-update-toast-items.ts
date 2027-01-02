import { agentCliManualUpdate } from '#shared/agent-launch/installation/agent-cli-update'
import { agentCliUpdateOfferedRow } from '#shared/agent-launch/installation/agent-cli-update-runs'
import {
  runAgentCliUpdateRow,
  type AgentCliUpdateRow
} from '../status-bar/updates/AgentCliUpdateList'
import { agentCliUpdateRowKey, type RunTarget, type TargetPhase } from './agent-cli-update-card-run'
import { openAgentCliUpdateFailure } from './agent-cli-update-failure-modal'
import type { AgentCliUpdateToastItem } from './AgentCliUpdateToastList'

/** The toast's list while it offers updates. */
export function offerToastItems(
  rows: readonly AgentCliUpdateRow[],
  hostLabels: ReadonlyMap<string, string | null>
): AgentCliUpdateToastItem[] {
  return rows.flatMap((row) =>
    row.update
      ? [
          {
            key: agentCliUpdateRowKey(row),
            hostLabel: hostLabels.get(row.hostKey) ?? null,
            agent: row.agent,
            from: row.update.installedVersion,
            to: row.update.latestVersion,
            status: agentCliUpdateOfferedRow(row).run?.phase ?? 'idle',
            manual: agentCliManualUpdate(row.update),
            onOpenFailure: () =>
              openAgentCliUpdateFailure({
                hostKey: row.hostKey,
                agent: row.agent,
                tryAgain: () => runAgentCliUpdateRow(row)
              })
          }
        ]
      : []
  )
}

/** The toast's list while it follows a run; `phases` holds each target's phase in order. */
export function runToastItems(
  targets: readonly RunTarget[],
  phases: readonly TargetPhase[],
  retry: (target: RunTarget) => void
): AgentCliUpdateToastItem[] {
  return targets.map((target, index) => ({
    key: agentCliUpdateRowKey(target),
    hostLabel: target.hostLabel,
    agent: target.agent,
    from: target.from,
    to: target.to,
    status: phases[index] ?? 'done',
    manual: null,
    onOpenFailure: () =>
      openAgentCliUpdateFailure({
        hostKey: target.hostKey,
        agent: target.agent,
        tryAgain: () => retry(target)
      })
  }))
}
