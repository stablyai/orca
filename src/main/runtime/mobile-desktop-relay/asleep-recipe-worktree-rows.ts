import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { isEphemeralVmSuspended } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-environment-sleep'
import type { EphemeralVmRuntimeRecord } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { DEFAULT_WORKSPACE_STATUS_ID } from '../../../shared/workspace/status/workspace-statuses'

/** Fields a phone's worktree list always expects on a relayed row. */
type AsleepRecipeRuntime = Pick<
  EphemeralVmRuntimeRecord,
  | 'workspaceId'
  | 'workspaceName'
  | 'repoId'
  | 'repoPath'
  | 'recipe'
  | 'recipeId'
  | 'status'
  | 'runtimeEnvironmentId'
>

/**
 * Build inactive phone rows from the desktop's recipe VM records when a suspended / resume_failed
 * environment has no live `worktree.ps` cache (#71635).
 */
export function asleepRecipeWorktreeRows(
  environmentId: string,
  runtimes: readonly AsleepRecipeRuntime[]
): MobileRelayServerWorktreeRow[] {
  const hostId = toRuntimeExecutionHostId(environmentId)
  const rows: MobileRelayServerWorktreeRow[] = []
  for (const runtime of runtimes) {
    if (
      runtime.runtimeEnvironmentId !== environmentId ||
      !runtime.workspaceId ||
      !isEphemeralVmSuspended(runtime)
    ) {
      continue
    }
    const displayName =
      runtime.workspaceName ?? runtime.recipe?.name ?? runtime.recipeId ?? runtime.workspaceId
    const repoId = runtime.repoId ?? runtime.workspaceId
    rows.push({
      hostId,
      worktreeId: runtime.workspaceId,
      repoId,
      repo: displayName,
      path: runtime.repoPath ?? '',
      branch: '',
      displayName,
      workspaceStatus: DEFAULT_WORKSPACE_STATUS_ID,
      sortOrder: 0,
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      linkedGitLabMR: null,
      linkedGitLabIssue: null,
      comment: '',
      isPinned: false,
      isActive: false,
      unread: false,
      liveTerminalCount: 0,
      hasAttachedPty: false,
      unverifiableTerminalCount: 0,
      lastOutputAt: null,
      preview: '',
      status: 'inactive',
      agents: []
    })
  }
  return rows
}

/** Mark cached live rows asleep so a suspended host never looks active on the phone. */
export function markRelayedWorktreesAsleep(
  rows: readonly MobileRelayServerWorktreeRow[]
): MobileRelayServerWorktreeRow[] {
  return rows.map((row) => ({
    ...row,
    isActive: false,
    unread: false,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unverifiableTerminalCount: 0,
    lastOutputAt: null,
    preview: typeof row.preview === 'string' ? row.preview : '',
    status: 'inactive',
    agents: [],
    hasHostSidebarActivity: false
  }))
}

export function isAsleepRelayHostHealth(health: string): health is 'suspended' | 'resume_failed' {
  return health === 'suspended' || health === 'resume_failed'
}

/**
 * Resolve phone worktree rows for a possibly asleep relay host: prefer the live cache,
 * else build inactive rows from recipe VM records when the host is suspended / resume_failed.
 * `runtimes` may throw (unreadable VM store); that is treated as no records.
 */
export function resolveRelayedWorktreesForPhone(
  health: string,
  cached: readonly MobileRelayServerWorktreeRow[] | null | undefined,
  environmentId: string,
  runtimes: (() => readonly AsleepRecipeRuntime[]) | readonly AsleepRecipeRuntime[]
): MobileRelayServerWorktreeRow[] | null {
  const asleep = isAsleepRelayHostHealth(health)
  let rows: MobileRelayServerWorktreeRow[] | null = cached ? [...cached] : null
  if (!rows && asleep) {
    let listed: readonly AsleepRecipeRuntime[] = []
    try {
      listed = typeof runtimes === 'function' ? runtimes() : runtimes
    } catch {
      listed = []
    }
    const fromRecord = asleepRecipeWorktreeRows(environmentId, listed)
    rows = fromRecord.length > 0 ? fromRecord : null
  }
  if (!rows) {
    return null
  }
  return asleep ? markRelayedWorktreesAsleep(rows) : rows
}
