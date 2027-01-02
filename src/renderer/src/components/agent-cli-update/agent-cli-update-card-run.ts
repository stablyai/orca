import type { AgentCliUpdateAgent } from '#shared/agent-launch/installation/agent-cli-update'
import type { AgentCliUpdateRow } from '../status-bar/updates/AgentCliUpdateList'

/** One CLI the card started updating, with the versions it showed. */
export type RunTarget = {
  hostKey: string
  /** The host heading the offer showed; null when it showed none. */
  hostLabel: string | null
  agent: AgentCliUpdateAgent
  from: string
  to: string
}
export type TargetPhase = 'queued' | 'running' | 'failed' | 'done'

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

function rowFor(
  target: RunTarget,
  rowsByKey: ReadonlyMap<string, AgentCliUpdateRow>
): AgentCliUpdateRow | null {
  return rowsByKey.get(agentCliUpdateRowKey(target)) ?? null
}

// A finished update drops its row from the store, so a missing run means it landed.
export function targetPhase(
  target: RunTarget,
  rowsByKey: ReadonlyMap<string, AgentCliUpdateRow>
): TargetPhase {
  const phase = rowFor(target, rowsByKey)?.run?.phase
  return phase === 'queued' || phase === 'running' || phase === 'failed' ? phase : 'done'
}

/** What the card says about a run: one unfinished CLI keeps it updating, then one failure decides. */
export function runView(phases: readonly TargetPhase[]): 'updating' | 'failed' | 'done' {
  if (phases.includes('running') || phases.includes('queued')) {
    return 'updating'
  }
  return phases.includes('failed') ? 'failed' : 'done'
}

/** The row Try again starts; null when its install turned unwritable since, leaving nothing to retry. */
export function retryableRow(
  target: RunTarget,
  rowsByKey: ReadonlyMap<string, AgentCliUpdateRow>
): AgentCliUpdateRow | null {
  const row = rowFor(target, rowsByKey)
  return row && !row.update?.message ? row : null
}

/** What a run follows: the versions and host headings its offer showed. */
export function runTargets(
  rows: readonly AgentCliUpdateRow[],
  hostLabels: ReadonlyMap<string, string | null>
): RunTarget[] {
  return rows.flatMap((row) =>
    row.update
      ? [
          {
            hostKey: row.hostKey,
            hostLabel: hostLabels.get(row.hostKey) ?? null,
            agent: row.agent,
            from: row.update.installedVersion,
            to: row.update.latestVersion
          }
        ]
      : []
  )
}
