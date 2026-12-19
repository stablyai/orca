import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  getEphemeralVmHostState,
  type ExecutionHostVmState
} from '../../../shared/execution-host/execution-host-health'
import { isEphemeralVmSuspended } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-environment-sleep'
import type { EphemeralVmRuntimeRecord } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { DEFAULT_WORKSPACE_STATUS_ID } from '../../../shared/workspace/status/workspace-statuses'
import { splitWorktreeId } from '../../../shared/worktree/id'

/** Fields a phone's worktree list always expects on a relayed row. */
type AsleepRecipeRuntime = Pick<
  EphemeralVmRuntimeRecord,
  | 'workspaceId'
  | 'workspaceName'
  | 'repoId'
  | 'recipe'
  | 'recipeId'
  | 'status'
  | 'runtimeEnvironmentId'
>

/** VM lifecycle for one environment from its recipe records (not transport health). */
export function recipeEnvironmentVmState(
  environmentId: string,
  runtimes: readonly AsleepRecipeRuntime[],
  waking = false
): ExecutionHostVmState | null {
  const runtime = runtimes.find(
    (entry) =>
      entry.runtimeEnvironmentId === environmentId &&
      entry.workspaceId !== undefined &&
      isEphemeralVmSuspended(entry)
  )
  return runtime ? getEphemeralVmHostState(runtime.status, waking) : null
}

export function isRecipeEnvironmentAsleep(
  environmentId: string,
  runtimes: readonly AsleepRecipeRuntime[]
): boolean {
  const state = recipeEnvironmentVmState(environmentId, runtimes)
  return state === 'suspended' || state === 'resume_failed'
}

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
    // `runtime.repoId` is the recipe's source repo; the attached workspace id names the VM repo.
    const repoId =
      splitWorktreeId(runtime.workspaceId)?.repoId || runtime.repoId || runtime.workspaceId
    rows.push({
      hostId,
      worktreeId: runtime.workspaceId,
      repoId,
      repo: displayName,
      // The desktop's checkout path is not the VM path; leave empty until the host wakes.
      path: '',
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

export type RelayedPhoneWorktrees = {
  worktrees: MobileRelayServerWorktreeRow[] | null
  /** True when rows come from / were normalized for a sleeping recipe VM. */
  asleep: boolean
  /** Live host still blocked by an oversized server reply (asleep hosts may bypass). */
  tooLarge?: true
}

/**
 * Resolve phone worktree rows from the live cache, or from recipe VM records when that
 * environment's record is suspended / resume_failed. Transport `host.health` is not used:
 * describePairedServerHosts never reports suspended (#71635).
 *
 * When `tooLarge` is set, the live cache is ignored so a suspended host can still rebuild
 * from the VM record; live hosts keep the oversized-response guard.
 */
export function resolveRelayedWorktreesForPhone(
  cached: readonly MobileRelayServerWorktreeRow[] | null | undefined,
  environmentId: string,
  runtimes: (() => readonly AsleepRecipeRuntime[]) | readonly AsleepRecipeRuntime[],
  options?: { tooLarge?: boolean }
): RelayedPhoneWorktrees {
  let listed: readonly AsleepRecipeRuntime[] = []
  try {
    listed = typeof runtimes === 'function' ? runtimes() : runtimes
  } catch {
    listed = []
  }
  const asleep = isRecipeEnvironmentAsleep(environmentId, listed)
  const source = options?.tooLarge ? null : cached
  // A successful empty worktree.ps is a miss for asleep hosts (need the VM record), not for live ones.
  const hasCachedRows = source != null && source.length > 0
  let resolved: RelayedPhoneWorktrees
  if (!hasCachedRows) {
    if (!asleep) {
      resolved = { worktrees: source == null ? null : [], asleep: false }
    } else {
      const fromRecord = asleepRecipeWorktreeRows(environmentId, listed)
      resolved = {
        worktrees: fromRecord.length > 0 ? fromRecord : null,
        asleep: true
      }
    }
  } else {
    resolved = {
      worktrees: asleep
        ? markRelayedWorktreesAsleep(source)
        : (source as MobileRelayServerWorktreeRow[]),
      asleep
    }
  }
  if (!options?.tooLarge) {
    return resolved
  }
  // Keep the oversized marker even when asleep rows fill in, so the phone still retries live reads.
  if (!(resolved.asleep && resolved.worktrees != null && resolved.worktrees.length > 0)) {
    return { worktrees: null, asleep: false, tooLarge: true }
  }
  return { ...resolved, tooLarge: true }
}
