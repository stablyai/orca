import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { normalizeWorkspaceSessionKeyToWorkspaceId as normalizeWorkspaceSessionKeyToWorktreeId } from '../../../../../shared/workspace/identity/workspace-scope'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { WORKSPACE_SESSION_FIELD_OWNERSHIP } from '../../../../../shared/workspace-session/workspace-session-host-field-ownership'
import {
  contestedPartitionHosts,
  pickPrimaryHostForClaims
} from '../../../../../shared/workspace-session/workspace-session-contested-primary-host'
import {
  isWorkspaceSessionRecord,
  type WorkspaceSessionRecord
} from '../../../../../shared/workspace-session/workspace-session-host-records'
import { isPureClientPartitionFrozenHost } from '../../../runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import type { WorkspaceRuntimeOwnerProjection } from '../ownership/workspace-runtime-host-ownership'
import {
  mergeWorkspaceSessionsFromHosts,
  nonLocalHostSessionEntries,
  type HostSessionSlices
} from './workspace-session-host-split'

/** Bare workspace IDs collide across hosts (STA-4343). Choose one primary from actual read partitions; park other claimants outside renderer state and write them back unchanged. Preserve that read decision on writes rather than rederive from catalog-only SSH claims. Known gap: unified bare-key renderer state shows primary tabs for both; full repair needs host-qualified tab keys. */

export type WorktreeHostClaims = ReadonlyMap<string, ReadonlySet<ExecutionHostId>>

/** True only when the catalog positively says `hostId` no longer holds the workspace. An id the
 *  catalog cannot speak for yet keeps its restored partition — the same rule the shadow uses. */
export function catalogReattributedAwayFrom(
  claims: WorktreeHostClaims,
  worktreeId: string,
  hostId: ExecutionHostId
): boolean {
  const claimed = claims.get(worktreeId)
  return Boolean(claimed) && !contestedPartitionHosts(claimed ?? []).includes(hostId)
}

const WORKTREE_KEYED_FIELDS = (
  Object.keys(WORKSPACE_SESSION_FIELD_OWNERSHIP) as (keyof WorkspaceSessionState)[]
).filter((field) => WORKSPACE_SESSION_FIELD_OWNERSHIP[field] === 'worktreeKeyed')

/** Share session-key normalization with partition adoption so read and write cannot drift. */

function resolveClaimedHostId(
  worktree: WorkspaceRuntimeOwnerProjection,
  repoHostById: ReadonlyMap<string, ExecutionHostId | null>
): ExecutionHostId | null {
  const runtimeOwner = worktree.runtimeOwnerEnvironmentId?.trim()
  if (runtimeOwner) {
    return toRuntimeExecutionHostId(runtimeOwner)
  }
  const parsed = parseExecutionHostId(worktree.hostId)
  if (parsed) {
    return parsed.id
  }
  // Attribute unqualified rows only to unique repo owners; guessing invents or hides host contests.
  return repoHostById.get(worktree.repoId) ?? null
}

export function indexWorktreeHostClaims(
  worktreesByRepo: Record<string, readonly WorkspaceRuntimeOwnerProjection[]>,
  repoHostById: ReadonlyMap<string, ExecutionHostId | null>
): WorktreeHostClaims {
  const claims = new Map<string, Set<ExecutionHostId>>()
  for (const worktrees of Object.values(worktreesByRepo)) {
    for (const worktree of worktrees) {
      const hostId = resolveClaimedHostId(worktree, repoHostById)
      if (!hostId) {
        continue
      }
      const existing = claims.get(worktree.id)
      if (existing) {
        existing.add(hostId)
      } else {
        claims.set(worktree.id, new Set([hostId]))
      }
    }
  }
  return claims
}

function definedHostIds(slices: HostSessionSlices): ExecutionHostId[] {
  return (Object.keys(slices) as ExecutionHostId[]).filter((hostId) => slices[hostId])
}

function indexHostIdsBySessionKey(
  slices: HostSessionSlices,
  hostIds: readonly ExecutionHostId[]
): Map<string, ExecutionHostId[]> {
  const hostIdsByKey = new Map<string, ExecutionHostId[]>()
  for (const hostId of hostIds) {
    for (const field of WORKTREE_KEYED_FIELDS) {
      const record = slices[hostId]?.[field]
      if (!isWorkspaceSessionRecord(record)) {
        continue
      }
      for (const key of Object.keys(record)) {
        const owners = hostIdsByKey.get(key)
        if (!owners) {
          hostIdsByKey.set(key, [hostId])
        } else if (!owners.includes(hostId)) {
          owners.push(hostId)
        }
      }
    }
  }
  return hostIdsByKey
}

function shadowHostEntries(
  slice: WorkspaceSessionState,
  hostId: ExecutionHostId,
  primaryByKey: ReadonlyMap<string, ExecutionHostId>
): { slice: WorkspaceSessionState; shadow: WorkspaceSessionState | null } {
  let nextSlice: WorkspaceSessionState | null = null
  let shadow: WorkspaceSessionState | null = null
  for (const field of WORKTREE_KEYED_FIELDS) {
    const record = slice[field]
    if (!isWorkspaceSessionRecord(record)) {
      continue
    }
    const kept: WorkspaceSessionRecord = {}
    const parked: WorkspaceSessionRecord = {}
    for (const [key, entry] of Object.entries(record)) {
      const primary = primaryByKey.get(key)
      if (primary && primary !== hostId) {
        parked[key] = entry
      } else {
        kept[key] = entry
      }
    }
    if (Object.keys(parked).length === 0) {
      continue
    }
    nextSlice ??= { ...slice }
    shadow ??= {} as WorkspaceSessionState
    ;(nextSlice as WorkspaceSessionRecord)[field] = kept
    ;(shadow as WorkspaceSessionRecord)[field] = parked
  }
  return { slice: nextSlice ?? slice, shadow }
}

/** Keep primary rows in merged slices and park other claimants. Record source partition for every live key, including uncontested ones, so write returns it there; contestedSessionKeys alone identifies collisions. */
export function extractContestedHostSessionEntries(slices: HostSessionSlices): {
  slices: HostSessionSlices
  shadow: HostSessionSlices
  primaryHostBySessionKey: Record<string, ExecutionHostId>
  contestedSessionKeys: Set<string>
} {
  const shadow: HostSessionSlices = {}
  const hostIds = definedHostIds(slices)
  const hostIdsByKey = indexHostIdsBySessionKey(slices, hostIds)
  const primaryHostBySessionKey: Record<string, ExecutionHostId> = {}
  const contestedSessionKeys = new Set<string>()
  for (const [key, owners] of hostIdsByKey) {
    // The floating workspace is this computer's own, even when only a server's slice names it.
    primaryHostBySessionKey[key] =
      key === FLOATING_TERMINAL_WORKTREE_ID
        ? LOCAL_EXECUTION_HOST_ID
        : pickPrimaryHostForClaims(owners)
    if (owners.length > 1) {
      contestedSessionKeys.add(key)
    }
  }
  if (hostIds.length < 2) {
    return { slices, shadow, primaryHostBySessionKey, contestedSessionKeys }
  }
  const primaryByKey = new Map<string, ExecutionHostId>()
  for (const [key, owners] of hostIdsByKey) {
    if (owners.length > 1) {
      primaryByKey.set(key, pickPrimaryHostForClaims(owners))
    }
  }
  if (primaryByKey.size === 0) {
    return { slices, shadow, primaryHostBySessionKey, contestedSessionKeys }
  }
  const next: HostSessionSlices = { ...slices }
  for (const hostId of hostIds) {
    const slice = slices[hostId]
    if (!slice) {
      continue
    }
    const result = shadowHostEntries(slice, hostId, primaryByKey)
    next[hostId] = result.slice
    if (result.shadow) {
      shadow[hostId] = result.shadow
    }
  }
  return { slices: next, shadow, primaryHostBySessionKey, contestedSessionKeys }
}

/** Beside local floating tabs a server's floating texts are parked; recovery takes them over from there,
 *  or a server that is no longer frozen would get a discarded one back.
 *  Frozen only: main drops the recovered text there, while a saved partition would bring it back. */
function moveFrozenFloatingDrafts(
  session: WorkspaceSessionState,
  shadow: HostSessionSlices
): { session: WorkspaceSessionState; shadow: HostSessionSlices } {
  const key = FLOATING_TERMINAL_WORKTREE_ID
  const files = [...(session.openFilesByWorktree?.[key] ?? [])]
  const left = { ...shadow }
  for (const [hostId, slice] of nonLocalHostSessionEntries(shadow)) {
    const { [key]: parked = [], ...others } = slice.openFilesByWorktree ?? {}
    const drafts = parked.filter((file) => file.workspaceMissing)
    if (drafts.length === 0 || !isPureClientPartitionFrozenHost(hostId)) {
      continue
    }
    files.push(...drafts)
    const kept = parked.filter((file) => !file.workspaceMissing)
    left[hostId] = {
      ...slice,
      openFilesByWorktree: kept.length > 0 ? { ...others, [key]: kept } : others
    }
  }
  return files.length === (session.openFilesByWorktree?.[key]?.length ?? 0)
    ? { session, shadow }
    : {
        session: {
          ...session,
          openFilesByWorktree: { ...session.openFilesByWorktree, [key]: files }
        },
        shadow: left
      }
}

export function mergeWorkspaceSessionsWithHostShadow(slices: HostSessionSlices): {
  session: WorkspaceSessionState
  slices: HostSessionSlices
  shadow: HostSessionSlices
  primaryHostBySessionKey: Record<string, ExecutionHostId>
  contestedSessionKeys: Set<string>
} {
  const extracted = extractContestedHostSessionEntries(slices)
  return {
    ...moveFrozenFloatingDrafts(
      mergeWorkspaceSessionsFromHosts(extracted.slices),
      extracted.shadow
    ),
    slices: extracted.slices,
    primaryHostBySessionKey: extracted.primaryHostBySessionKey,
    contestedSessionKeys: extracted.contestedSessionKeys
  }
}

function hostStillClaimsKey(
  claims: WorktreeHostClaims,
  key: string,
  hostId: ExecutionHostId
): boolean {
  const claimed = claims.get(normalizeWorkspaceSessionKeyToWorktreeId(key))
  // Missing/unhydrated/folder catalog rows prove no ownership loss; drop only on positive reattribution.
  return !claimed || claimed.has(hostId)
}

/** Whether the slices will be applied as a merge-by-field patch or a full partition replace. */
export type HostSessionWriteMode = 'patch' | 'replace'

/** Restore parked co-claimant rows to their own split slices before writing so primary updates cannot erase them. */
export function attachHostSessionShadow(
  slices: HostSessionSlices,
  shadow: HostSessionSlices | undefined,
  claims: WorktreeHostClaims,
  mode: HostSessionWriteMode
): void {
  if (!shadow) {
    return
  }
  for (const [hostId, shadowSlice] of Object.entries(shadow) as [
    ExecutionHostId,
    WorkspaceSessionState | undefined
  ][]) {
    const slice = slices[hostId]
    if (!slice || !shadowSlice) {
      continue
    }
    for (const field of WORKTREE_KEYED_FIELDS) {
      const parked = shadowSlice[field]
      if (!isWorkspaceSessionRecord(parked)) {
        continue
      }
      let target = slice[field]
      if (!isWorkspaceSessionRecord(target)) {
        // Omitted patch fields remain untouched, but full partition replacement erases them; include parked fields for full writes.
        if (mode === 'patch') {
          continue
        }
        target = {}
        ;(slice as WorkspaceSessionRecord)[field] = target
      }
      for (const [key, entry] of Object.entries(parked)) {
        if (Object.hasOwn(target, key) || !hostStillClaimsKey(claims, key, hostId)) {
          continue
        }
        target[key] = entry
      }
    }
  }
}
