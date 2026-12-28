import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { normalizeWorkspaceSessionKeyToWorkspaceId as normalizeWorkspaceSessionKeyToWorktreeId } from '../../../../../shared/workspace/identity/workspace-scope'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import { WORKSPACE_SESSION_FIELD_OWNERSHIP } from '../../../../../shared/workspace-session/workspace-session-host-field-ownership'
import {
  contestedPartitionHosts,
  pickPrimaryHostForClaims
} from '../../../../../shared/workspace-session/workspace-session-contested-primary-host'
import {
  buildWorktreeIdByTabId,
  isWorkspaceSessionRecord,
  type WorkspaceSessionRecord
} from '../../../../../shared/workspace-session/workspace-session-host-records'
import { unsavedDraftFiles } from '#shared/workspace-session/repeated-editor-files'
import { ownWorkspaceEntries } from '../ownership/own-workspace-entries'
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

const TAB_KEYED_FIELDS = (
  Object.keys(WORKSPACE_SESSION_FIELD_OWNERSHIP) as (keyof WorkspaceSessionState)[]
).filter((field) => WORKSPACE_SESSION_FIELD_OWNERSHIP[field] === 'tabKeyed')

const SHADOW_RESTORE_FIELDS = [...WORKTREE_KEYED_FIELDS, ...TAB_KEYED_FIELDS]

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
  const worktreeIdByTabId = buildWorktreeIdByTabId(slice)
  for (const field of TAB_KEYED_FIELDS) {
    const record = slice[field]
    if (!isWorkspaceSessionRecord(record)) {
      continue
    }
    const kept: WorkspaceSessionRecord = {}
    const parked: WorkspaceSessionRecord = {}
    for (const [tabId, entry] of Object.entries(record)) {
      const worktreeId = worktreeIdByTabId.get(tabId)
      const primary = worktreeId === undefined ? undefined : primaryByKey.get(worktreeId)
      if (worktreeId !== undefined && primary && primary !== hostId) {
        parked[tabId] = entry
      } else {
        kept[tabId] = entry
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
  const primaryByKey = new Map<string, ExecutionHostId>()
  for (const [key, owners] of hostIdsByKey) {
    const floating = isFloatingWorkspaceId(key)
    // The floating workspace is this computer's own, even when only a server's slice names it.
    primaryHostBySessionKey[key] = floating
      ? LOCAL_EXECUTION_HOST_ID
      : pickPrimaryHostForClaims(owners)
    if (owners.length > 1) {
      contestedSessionKeys.add(key)
    }
    // Foreign floating rows are parked for every non-local slice, including one that names the key alone.
    if (floating || owners.length > 1) {
      primaryByKey.set(key, floating ? LOCAL_EXECUTION_HOST_ID : pickPrimaryHostForClaims(owners))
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

export function mergeWorkspaceSessionsWithHostShadow(slices: HostSessionSlices): {
  session: WorkspaceSessionState
  slices: HostSessionSlices
  shadow: HostSessionSlices
  primaryHostBySessionKey: Record<string, ExecutionHostId>
  contestedSessionKeys: Set<string>
} {
  const extracted = extractContestedHostSessionEntries(slices)
  const session = mergeWorkspaceSessionsFromHosts(extracted.slices)
  // Unsaved foreign floating texts (including nested strandedDrafts) feed draft recovery; read-only drafts and clean files stay parked.
  const recoveredDrafts: NonNullable<WorkspaceSessionState['openFilesByWorktree']> = {}
  for (const [, shadowSlice] of nonLocalHostSessionEntries(extracted.shadow)) {
    for (const [key, files] of ownWorkspaceEntries(shadowSlice.openFilesByWorktree ?? {})) {
      if (!isFloatingWorkspaceId(key)) {
        continue
      }
      const drafts = unsavedDraftFiles(files)
      if (drafts.length > 0) {
        recoveredDrafts[key] = [...(recoveredDrafts[key] ?? []), ...drafts]
      }
    }
  }
  for (const [key, drafts] of Object.entries(recoveredDrafts)) {
    session.openFilesByWorktree = {
      ...session.openFilesByWorktree,
      [key]: [...(session.openFilesByWorktree?.[key] ?? []), ...drafts]
    }
  }
  return {
    session,
    slices: extracted.slices,
    shadow: extracted.shadow,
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
    const worktreeIdByTabId = buildWorktreeIdByTabId(shadowSlice)
    for (const field of SHADOW_RESTORE_FIELDS) {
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
      const tabKeyed = WORKSPACE_SESSION_FIELD_OWNERSHIP[field] === 'tabKeyed'
      for (const [key, entry] of Object.entries(parked)) {
        const claimKey = tabKeyed ? worktreeIdByTabId.get(key) : key
        if (
          Object.hasOwn(target, key) ||
          (claimKey !== undefined && !hostStillClaimsKey(claims, claimKey, hostId))
        ) {
          continue
        }
        target[key] = entry
      }
    }
  }
}
