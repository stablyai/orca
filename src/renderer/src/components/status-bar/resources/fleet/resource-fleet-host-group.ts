import type { WorktreeMemory } from '../../../../../../shared/diagnostics/process-stats-types'
import type { ResourceHostGroup } from '../workspace-attribution/resource-host-groups'
import type {
  UnifiedProjectGroup,
  UnifiedWorktreeRow
} from '../workspace-attribution/resource-usage-merge-types'
import type { FleetPickKey } from './resource-fleet-picks'

/** A fleet worker's workspaces as Resources rows: host-qualified ids (this window holds no such
 *  workspace), read-only terminals numbered in the host's order. */
export function fleetWorkerHostGroup(
  key: FleetPickKey,
  label: string,
  worktrees: readonly WorktreeMemory[],
  terminalLabel: (n: number) => string
): ResourceHostGroup {
  const byRepo = new Map<string, UnifiedWorktreeRow[]>()
  for (const wt of worktrees) {
    const row: UnifiedWorktreeRow = {
      worktreeId: `${key}|${wt.worktreeId}`,
      worktreeName: wt.worktreeName,
      repoId: `${key}|${wt.repoId}`,
      repoName: wt.repoName,
      cpu: wt.cpu,
      memory: wt.memory,
      history: wt.history,
      hasLocalSamples: true,
      isRemote: true,
      hostLabel: label,
      unplaced: true,
      sessions: wt.sessions.map((s, index) => ({
        sessionId: s.sessionId,
        paneKey: s.paneKey,
        pid: s.pid,
        label: terminalLabel(index + 1),
        bound: true,
        agentOwnership: 'unknown',
        tabId: null,
        cpu: s.cpu,
        memory: s.memory,
        hasLocalSamples: true,
        readOnly: true
      })),
      ...(wt.chats ? { chats: wt.chats } : {}),
      browsers: []
    }
    byRepo.set(row.repoId, [...(byRepo.get(row.repoId) ?? []), row])
  }
  const repos = [...byRepo.values()].map((rows): UnifiedProjectGroup => ({
    repoId: rows[0].repoId,
    repoName: rows[0].repoName,
    cpu: rows.reduce((sum, row) => sum + (row.cpu ?? 0), 0),
    memory: rows.reduce((sum, row) => sum + (row.memory ?? 0), 0),
    hasRemoteChildren: true,
    worktrees: rows
  }))
  return { hostId: key, label, repos }
}
