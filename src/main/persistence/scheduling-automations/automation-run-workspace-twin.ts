import {
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { WORKTREE_ID_SEPARATOR } from '../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import {
  executionHostOfPartition,
  normalizeWorkspaceSessionPartitionId
} from '../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../../../shared/worktree/host-qualified-identity'
import { getRepoMainWorktreeId, worktreeIdentityKey } from '../../../shared/worktree/id'
import {
  collectSessionFieldOwners,
  WORKSPACE_SESSION_WORKTREE_REFERENCE_KIND
} from '../restoring-sessions/session-worktree-ownership'

type TwinMatchContext = {
  targetHostId: ExecutionHostId
  targetWorktreeId: string
  targetRepoId: string | null
  localOwnsTargetRepo: boolean
  isOtherHost: (hostId: string | null | undefined) => boolean
  matchesTarget: (candidateId: string | null | undefined) => boolean
}

const SKIPPED_SESSION_FIELDS = new Set<keyof WorkspaceSessionState>([
  'activeWorktreeId',
  'activeWorkspaceKey',
  'clientHostedBrowserCloseIntentsByEnvironment',
  'pairedTerminalTabCloseIntentsByEnvironment'
])

function closeIntentsHaveOtherHostWorkspace(
  byEnvironment: Readonly<Record<string, readonly { worktreeId?: string | null }[]>> | undefined,
  ctx: TwinMatchContext
): boolean {
  for (const [envId, rows] of Object.entries(byEnvironment ?? {})) {
    if (
      Array.isArray(rows) &&
      ctx.isOtherHost(toRuntimeExecutionHostId(envId)) &&
      rows.some((row) => ctx.matchesTarget(row?.worktreeId))
    ) {
      return true
    }
  }
  return false
}

function sessionHasOtherHostWorkspace(
  session: WorkspaceSessionState,
  partitionHostId: ExecutionHostId,
  allowUnqualified: boolean,
  ctx: TwinMatchContext
): boolean {
  if (
    closeIntentsHaveOtherHostWorkspace(session.clientHostedBrowserCloseIntentsByEnvironment, ctx) ||
    closeIntentsHaveOtherHostWorkspace(session.pairedTerminalTabCloseIntentsByEnvironment, ctx)
  ) {
    return true
  }
  const activeHost = canonicalExecutionHostId(session.activeWorkspaceExecutionHostId)
  // Global focus fields on non-local partitions may be copied from local; only trust unstamped focus on the local partition.
  const activeOwner =
    activeHost ??
    (allowUnqualified && partitionHostId === LOCAL_EXECUTION_HOST_ID
      ? LOCAL_EXECUTION_HOST_ID
      : null)
  if (
    ctx.isOtherHost(activeOwner) &&
    (ctx.matchesTarget(session.activeWorktreeId) || ctx.matchesTarget(session.activeWorkspaceKey))
  ) {
    return true
  }
  if (!allowUnqualified) {
    return Object.keys(session.lastVisitedAtByWorktreeId ?? {}).some(
      (key) =>
        isWorktreeHostIdentity(key) &&
        ctx.isOtherHost(getExecutionHostIdFromWorktreeHostIdentity(key)) &&
        ctx.matchesTarget(getWorktreeIdFromHostIdentity(key))
    )
  }
  let matched = false
  for (const field of Object.keys(
    WORKSPACE_SESSION_WORKTREE_REFERENCE_KIND
  ) as (keyof WorkspaceSessionState)[]) {
    if (SKIPPED_SESSION_FIELDS.has(field)) {
      continue
    }
    collectSessionFieldOwners(
      session[field],
      WORKSPACE_SESSION_WORKTREE_REFERENCE_KIND[field],
      (ownerKey) => {
        if (matched || !ownerKey) {
          return
        }
        if (isWorktreeHostIdentity(ownerKey)) {
          if (
            ctx.isOtherHost(getExecutionHostIdFromWorktreeHostIdentity(ownerKey)) &&
            ctx.matchesTarget(getWorktreeIdFromHostIdentity(ownerKey))
          ) {
            matched = true
          }
        } else if (ctx.isOtherHost(partitionHostId) && ctx.matchesTarget(ownerKey)) {
          matched = true
        }
      }
    )
    if (matched) {
      return true
    }
  }
  return false
}

function worktreeMetadataHasOtherHostWorkspace(
  state: PersistedState,
  ctx: TwinMatchContext
): boolean {
  const byIdentity = state.worktreeMetaByIdentity
  for (const [alias, identityKeys] of Object.entries(state.worktreeIdentityAliases ?? {})) {
    if (
      !Array.isArray(identityKeys) ||
      identityKeys.length === 0 ||
      !ctx.matchesTarget(getWorktreeIdFromHostIdentity(alias))
    ) {
      continue
    }
    if (ctx.isOtherHost(getExecutionHostIdFromWorktreeHostIdentity(alias))) {
      return true
    }
    if (identityKeys.some((idKey) => ctx.isOtherHost(byIdentity?.[idKey]?.hostId))) {
      return true
    }
  }
  const allowUnstampedLocal =
    ctx.targetHostId !== LOCAL_EXECUTION_HOST_ID &&
    (ctx.targetRepoId === null || ctx.localOwnsTargetRepo)
  for (const [worktreeId, meta] of Object.entries(state.worktreeMeta ?? {})) {
    if (!meta || !ctx.matchesTarget(worktreeId)) {
      continue
    }
    if (meta.hostId ? ctx.isOtherHost(meta.hostId) : allowUnstampedLocal) {
      return true
    }
  }
  return false
}

function snapshotsAndAutomationsHaveOtherHostWorkspace(
  state: PersistedState,
  ctx: TwinMatchContext
): boolean {
  for (const [envId, snapshot] of Object.entries(state.remoteLayoutSnapshots ?? {})) {
    if (
      ctx.isOtherHost(toRuntimeExecutionHostId(envId)) &&
      Object.keys(snapshot?.workspaces ?? {}).some((id) => ctx.matchesTarget(id))
    ) {
      return true
    }
  }
  for (const [envId, snapshot] of Object.entries(state.hostRepoCatalogSnapshots ?? {})) {
    if (!ctx.isOtherHost(toRuntimeExecutionHostId(envId))) {
      continue
    }
    for (const repo of snapshot?.repos ?? []) {
      const hit =
        ctx.targetRepoId !== null
          ? ctx.matchesTarget(
              getRepoMainWorktreeId({ ...repo, folderUpgradeGitRootPath: undefined })
            )
          : repo.id === ctx.targetWorktreeId
      if (hit) {
        return true
      }
    }
  }
  const allowUnstampedLocal =
    ctx.targetHostId !== LOCAL_EXECUTION_HOST_ID &&
    (ctx.targetRepoId === null || ctx.localOwnsTargetRepo)
  for (const otherAuto of state.automations ?? []) {
    if (!otherAuto.workspaceId || !ctx.matchesTarget(otherAuto.workspaceId)) {
      continue
    }
    if (otherAuto.runContext) {
      if (ctx.isOtherHost(otherAuto.runContext.hostId)) {
        return true
      }
    } else if (otherAuto.schedulerOwner === 'remote_host_service') {
      if (parseExecutionHostId(ctx.targetHostId)?.kind !== 'runtime') {
        return true
      }
    } else if (otherAuto.executionTargetType === 'ssh') {
      const sshId = otherAuto.executionTargetId?.trim()
      if (sshId && ctx.isOtherHost(toSshExecutionHostId(sshId))) {
        return true
      }
    } else if (otherAuto.executionTargetType === 'local' && allowUnstampedLocal) {
      return true
    }
  }
  return (state.automationRuns ?? []).some(
    (otherRun) =>
      otherRun.runContext &&
      ctx.isOtherHost(otherRun.runContext.hostId) &&
      ctx.matchesTarget(otherRun.workspaceId)
  )
}

/** True when persisted state shows another execution host owns or references the same workspace. */
export function otherHostHasWorkspace(
  state: PersistedState,
  targetHostId: ExecutionHostId,
  targetWorktreeId: string,
  targetRepoId: string | null
): boolean {
  const targetKey = worktreeIdentityKey(targetWorktreeId)
  const targetRepoPrefix = targetRepoId !== null ? `${targetRepoId}${WORKTREE_ID_SEPARATOR}` : null
  const matchesTarget = (candidateId: string | null | undefined): boolean => {
    if (!candidateId) {
      return false
    }
    const scope = parseWorkspaceKey(candidateId)
    if (scope?.type === 'folder') {
      return false
    }
    const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : candidateId
    if (worktreeId === targetWorktreeId) {
      return true
    }
    if (targetRepoPrefix !== null && !worktreeId.startsWith(targetRepoPrefix)) {
      return false
    }
    return worktreeIdentityKey(worktreeId) === targetKey
  }
  const isOtherHost = (hostId: string | null | undefined): boolean => {
    const normalized = canonicalExecutionHostId(hostId)
    return normalized !== null && normalized !== targetHostId
  }

  let localOwnsTargetRepo = false
  for (const repo of state.repos ?? []) {
    const repoHostId = canonicalExecutionHostId(getRepoExecutionHostId(repo))
    if (!repoHostId || repoHostId === targetHostId) {
      continue
    }
    if (
      repoHostId === LOCAL_EXECUTION_HOST_ID &&
      targetRepoId !== null &&
      repo.id === targetRepoId
    ) {
      localOwnsTargetRepo = true
    }
    if (
      targetRepoId !== null
        ? matchesTarget(getRepoMainWorktreeId(repo))
        : repo.id === targetWorktreeId
    ) {
      return true
    }
  }

  const ctx: TwinMatchContext = {
    targetHostId,
    targetWorktreeId,
    targetRepoId,
    localOwnsTargetRepo,
    isOtherHost,
    matchesTarget
  }
  if (worktreeMetadataHasOtherHostWorkspace(state, ctx)) {
    return true
  }
  if (
    state.workspaceSession &&
    sessionHasOtherHostWorkspace(
      state.workspaceSession,
      LOCAL_EXECUTION_HOST_ID,
      targetHostId !== LOCAL_EXECUTION_HOST_ID && (targetRepoId === null || localOwnsTargetRepo),
      ctx
    )
  ) {
    return true
  }
  for (const [partitionKey, session] of Object.entries(state.workspaceSessionsByHostId ?? {})) {
    const partitionId = session ? normalizeWorkspaceSessionPartitionId(partitionKey) : null
    if (!session || !partitionId) {
      continue
    }
    const partitionHostId = executionHostOfPartition(partitionId)
    if (sessionHasOtherHostWorkspace(session, partitionHostId, isOtherHost(partitionHostId), ctx)) {
      return true
    }
  }
  return snapshotsAndAutomationsHaveOtherHostWorkspace(state, ctx)
}
