import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  isEphemeralVmSuspended,
  isRecipeVmRuntimeEnvironment
} from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-environment-sleep'
import { readCachedEphemeralVmRuntimeStore } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-async'
import type { EphemeralVmRuntimeRecord } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import {
  getWorktreePathBasenameFromId,
  splitWorktreeIdForFilesystem
} from '../../../shared/worktree/id'
import type { MobileDesktopRelayHostListing } from './mobile-desktop-relay-hosts'

const ASLEEP_ACTIVITY = {
  isActive: false,
  hasHostSidebarActivity: false,
  unread: false,
  liveTerminalCount: 0,
  hasAttachedPty: false,
  unverifiableTerminalCount: 0,
  lastOutputAt: null,
  preview: '',
  status: 'inactive'
} as const

const asleepCachedRows = new WeakMap<
  readonly MobileRelayServerWorktreeRow[],
  readonly MobileRelayServerWorktreeRow[]
>()
const synthesizedByRuntimes = new WeakMap<
  readonly EphemeralVmRuntimeRecord[],
  Map<string, { key: string; rows: readonly MobileRelayServerWorktreeRow[] }>
>()

const pathBasename = (p: string | undefined) =>
  p
    ?.trim()
    .replace(/[\\/]+$/g, '')
    .split(/[\\/]/)
    .findLast(Boolean)
    ?.trim() || undefined

function asleepRecipeWorktreeRows(
  environmentId: string,
  runtimes: readonly EphemeralVmRuntimeRecord[],
  repoNameFor?: (repoId: string) => string | undefined
): MobileRelayServerWorktreeRow[] {
  const hostId = toRuntimeExecutionHostId(environmentId)
  const rows: MobileRelayServerWorktreeRow[] = []
  const seen = new Set<string>()
  for (const r of runtimes) {
    if (!r.workspaceId || seen.has(r.workspaceId)) {
      continue
    }
    seen.add(r.workspaceId)
    const parsed = splitWorktreeIdForFilesystem(r.workspaceId)
    const displayName =
      r.workspaceName ??
      getWorktreePathBasenameFromId(r.workspaceId) ??
      r.recipe?.name ??
      r.recipeId ??
      r.workspaceId
    rows.push({
      ...ASLEEP_ACTIVITY,
      hostId,
      worktreeId: r.workspaceId,
      repoId: parsed?.repoId || r.repoId || r.workspaceId,
      repo:
        (r.repoId ? repoNameFor?.(r.repoId) : undefined) || pathBasename(r.repoPath) || displayName,
      path: parsed?.worktreePath ?? '',
      branch: '',
      displayName,
      linkedPR: null,
      isArchived: false,
      isMainWorktree: false,
      isPinned: false,
      agents: []
    })
  }
  return rows
}

function markRelayedWorktreesAsleep(
  rows: readonly MobileRelayServerWorktreeRow[]
): readonly MobileRelayServerWorktreeRow[] {
  const existing = asleepCachedRows.get(rows)
  if (existing) {
    return existing
  }
  const mapped = rows.map(
    ({ sidebarStatus: _s, workingMode: _w, emptyChatAgentTypes: _icons, ...rest }) => ({
      ...rest,
      ...ASLEEP_ACTIVITY,
      hostId: rest.hostId,
      linkedPR: 'linkedPR' in rest ? rest.linkedPR : null,
      agents: []
    })
  )
  asleepCachedRows.set(rows, mapped)
  return mapped
}

/** Resolve phone rows from live cache, or durable VM records when the recipe VM is asleep. */
export function resolveRelayedWorktreesForPhone(
  cached: readonly MobileRelayServerWorktreeRow[] | null | undefined,
  environmentId: string,
  listed: readonly EphemeralVmRuntimeRecord[],
  options?: {
    tooLarge?: boolean
    availableCheckedAt?: number | null
    repoNameFor?: (repoId: string) => string | undefined
  }
): { worktrees: readonly MobileRelayServerWorktreeRow[] | null; asleep: boolean; tooLarge?: true } {
  const checkedAt = options?.availableCheckedAt ?? null
  // Records are newest-first; if the newest active record is not suspended, older uncleaned records cannot mark the host asleep.
  const latest = listed.find(
    (entry) =>
      entry.runtimeEnvironmentId === environmentId &&
      entry.status !== 'cleaned' &&
      entry.status !== 'cleanup_pending'
  )
  const isAsleepRecord = (entry: EphemeralVmRuntimeRecord) =>
    entry.runtimeEnvironmentId === environmentId &&
    isEphemeralVmSuspended(entry) &&
    // An answering server verified after suspend (e.g. resumed outside Orca) wins over a stale record.
    (checkedAt === null || (typeof entry.updatedAt === 'number' && checkedAt <= entry.updatedAt))
  const asleep =
    latest && isAsleepRecord(latest)
      ? listed.filter((entry) => Boolean(entry.workspaceId) && isAsleepRecord(entry))
      : []
  const tooLarge = options?.tooLarge ? ({ tooLarge: true as const } as const) : {}
  if (asleep.length === 0) {
    return { worktrees: options?.tooLarge ? null : (cached ?? null), asleep: false, ...tooLarge }
  }
  const source = options?.tooLarge ? null : cached
  let worktrees: readonly MobileRelayServerWorktreeRow[]
  if (source?.length) {
    worktrees = markRelayedWorktreesAsleep(source)
  } else {
    const key = asleep
      .map((e) => `${e.workspaceId}\0${e.repoId ? (options?.repoNameFor?.(e.repoId) ?? '') : ''}`)
      .join('\n')
    const byEnv = synthesizedByRuntimes.get(listed) ?? new Map()
    synthesizedByRuntimes.set(listed, byEnv)
    const hit = byEnv.get(environmentId)
    if (hit?.key === key) {
      worktrees = hit.rows
    } else {
      worktrees = asleepRecipeWorktreeRows(environmentId, asleep, options?.repoNameFor)
      byEnv.set(environmentId, { key, rows: worktrees })
    }
  }
  return { worktrees: worktrees.length > 0 ? worktrees : null, asleep: true, ...tooLarge }
}

export type MobileRelayAsleepRuntimesLookup = (
  environment: Pick<MobileDesktopRelayHostListing, 'id' | 'source' | 'orcadDeployment'>
) => readonly EphemeralVmRuntimeRecord[] | Promise<readonly EphemeralVmRuntimeRecord[] | undefined>

/** Async cached recipe-VM lookup + source-repo display name resolver for MobileRelayHostCatalog. */
export function createRecipeVmRelayLookups(
  userDataPath: string,
  getRepos: () => readonly { id: string; displayName: string }[] | undefined
) {
  return {
    asleepRuntimesFor: (async (environment) => {
      if (!isRecipeVmRuntimeEnvironment(environment)) {
        return []
      }
      const { runtimes, primaryMissing } = await readCachedEphemeralVmRuntimeStore(userDataPath)
      return primaryMissing &&
        !runtimes.some((entry) => entry.runtimeEnvironmentId === environment.id)
        ? undefined
        : runtimes
    }) satisfies MobileRelayAsleepRuntimesLookup,
    repoNameFor: (repoId: string) => getRepos()?.find((repo) => repo.id === repoId)?.displayName
  }
}
