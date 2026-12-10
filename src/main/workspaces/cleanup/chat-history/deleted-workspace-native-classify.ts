import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionLeaseIsReleased } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { isFloatingWorkspaceId } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import { readAllWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { agentSessionRecordLastUsedAt } from '../../../runtime/agent-session/records/agent-session-record-forget'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { isLocalBotHomeDirectory } from './deleted-bot-home-paths'

export type NativeChatSweepClassification =
  | { kind: 'candidate'; path: string }
  | { kind: 'folderCandidate'; workspaceId: string; removedAt: number }
  | { kind: 'outOfScope' }
  | { kind: 'activeOrOpen' }
  | { kind: 'idleGrace' }

/** Classifies a native chat for workspace-deletion cleanup without touching the filesystem. */
export function classifyNativeChatForSweep(
  record: AgentSessionRecord,
  now: number,
  botsRoots?: string | readonly string[] | null,
  folderTombstones?: ReadonlyMap<string, number>
): NativeChatSweepClassification {
  const { location } = record
  if (
    normalizeExecutionHostId(location.executionHostId) !== LOCAL_EXECUTION_HOST_ID ||
    location.wslDistro !== null
  ) {
    return { kind: 'outOfScope' }
  }
  let path: string | undefined
  if (location.workspaceKind === 'git-worktree') {
    const worktreePath = splitWorktreeId(location.workspaceId)?.worktreePath
    if (worktreePath && !parseWslUncPath(worktreePath)) {
      path = worktreePath
    }
  } else if (location.workspaceKind === 'folder') {
    const launchDirectory = record.launchDirectory
    if (
      !isFloatingWorkspaceId(location.workspaceId) &&
      launchDirectory &&
      isLocalBotHomeDirectory(launchDirectory, botsRoots)
    ) {
      path = launchDirectory
    } else {
      const removedAt = folderTombstones?.get(location.workspaceId)
      if (removedAt === undefined) {
        return { kind: 'outOfScope' }
      }
      if (!agentSessionLeaseIsReleased(record.lease)) {
        return { kind: 'activeOrOpen' }
      }
      const lastUsedAt = agentSessionRecordLastUsedAt(record)
      if (now - lastUsedAt < WORKSPACE_CLEANUP_RULE_GRACE_MS || lastUsedAt > removedAt) {
        return { kind: 'idleGrace' }
      }
      return { kind: 'folderCandidate', workspaceId: location.workspaceId, removedAt }
    }
  }
  if (!path) {
    return { kind: 'outOfScope' }
  }
  if (!agentSessionLeaseIsReleased(record.lease)) {
    return { kind: 'activeOrOpen' }
  }
  if (now - agentSessionRecordLastUsedAt(record) < WORKSPACE_CLEANUP_RULE_GRACE_MS) {
    return { kind: 'idleGrace' }
  }
  return { kind: 'candidate', path }
}

export function readListedWorkspaceIds(store: RuntimeStore): Set<string> {
  const ids = new Set<string>()
  for (const fw of store.getFolderWorkspaces?.() ?? []) {
    ids.add(fw.id)
    ids.add(folderWorkspaceKey(fw.id))
  }
  for (const id of Object.keys(store.getAllWorktreeMeta())) {
    ids.add(id)
  }
  for (const id of Object.keys(readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID))) {
    ids.add(id)
  }
  return ids
}
