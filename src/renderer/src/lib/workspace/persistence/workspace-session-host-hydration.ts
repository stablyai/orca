import { isBackendUnavailableError } from '../../../runtime/hosts/wsl/wsl-distro-running-signal'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  onPureClientPartitionFrozenChanged,
  setPureClientPartitionFrozen
} from '../../../runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  normalizeWorkspaceSessionKeyToWorkspaceId as normalizeWorkspaceSessionKeyToWorktreeId
} from '../../../../../shared/workspace/identity/workspace-scope'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey
} from '../../../../../shared/workspace/identity/person-workspace-key'
import {
  adoptStrandedHostPartitionSession,
  partitionRowsTheWriteWontReturn,
  workspaceIdsNamedByPartition
} from '../../../../../shared/workspace-session/workspace-session-stranded-partition-adoption'
import { dedupeWorkspaceSessionBrowserWorkspaces } from '../../../../../shared/workspace-session/workspace-session-browser-dedupe'
import { ownWorkspaceEntries } from '../ownership/own-workspace-entries'
import { mergeWorkspaceSessionsWithHostShadow } from './workspace-session-host-contention'

import { nonLocalHostSessionEntries, type HostSessionSlices } from './workspace-session-host-split'
import {
  sshPartitionCatalogAttribution,
  workspacesHeldByManagedServers
} from './workspace-session-ssh-partition-attribution'
import { isPlainRecord } from '../../../../../shared/validation/plain-record'

type SessionReadApi = {
  get: (hostId?: ExecutionHostId) => Promise<WorkspaceSessionState>
  /** Enumerate actual persisted partitions, including SSH folder-only hosts absent from repos. Optional channel preserves older-main catalog-only startup. */
  listHostIds?: () => Promise<ExecutionHostId[]>
  /** Pure-client paired servers whose runtime:* partition is frozen (offline last-seen or settled handover). */
  listPureClientFrozen?: () => Promise<string[]>
  onPureClientFrozenChanged?: (
    callback: (payload: { environmentId: string; frozen: boolean }) => void
  ) => () => void
  /** Moves rows between the partitions read, before each contested key picks its primary. */
  arrange?: (slices: HostSessionSlices) => HostSessionSlices
}

export type WorkspaceSessionHostRead = {
  session: WorkspaceSessionState
  runtimeHostIdByWorkspaceSessionKey: Record<string, ExecutionHostId>
  contestedHostWorkspaceSessions: HostSessionSlices
  contestedPrimaryHostBySessionKey: Record<string, ExecutionHostId>
  /** Session keys whose terminal tabs came from a runtime partition, not merely some other field. */
  serverSavedTerminalKeys: ReadonlySet<string>
  /** Runtime partitions this read actually loaded, so a later write may speak for all of their rows. */
  hydratedRuntimeSessionHostIds: ExecutionHostId[]
  /** Raw main-owned partitions (`local` and `ssh:*`) returned by `session:get` for initial-save diffing. */
  hydratedMainOwnedSessionsByHost?: Partial<Record<ExecutionHostId, WorkspaceSessionState>>
}

const WORKSPACE_SESSION_KEYED_FIELDS = [
  'tabsByWorktree',
  'openFilesByWorktree',
  'activeFileIdByWorktree',
  'activeBrowserTabIdByWorktree',
  'activeTabTypeByWorktree',
  'activeTabIdByWorktree',
  'browserTabsByWorktree',
  'unifiedTabs',
  'tabGroups',
  'tabGroupLayouts',
  'activeGroupIdByWorktree',
  'lastVisitedAtByWorktreeId',
  'defaultTerminalTabsAppliedByWorktreeId'
] as const satisfies readonly (keyof WorkspaceSessionState)[]

function addWorkspaceSessionKeyForOwnerMap(ids: Set<string>, value: unknown): void {
  if (typeof value === 'string') {
    ids.add(normalizeWorkspaceSessionKeyToWorktreeId(value))
  }
}

function collectWorkspaceSessionKeysFromHostSession(session: WorkspaceSessionState): string[] {
  const ids = new Set<string>()
  for (const field of WORKSPACE_SESSION_KEYED_FIELDS) {
    const value = session[field]
    if (isPlainRecord(value)) {
      for (const id of Object.keys(value)) {
        addWorkspaceSessionKeyForOwnerMap(ids, id)
      }
    }
  }
  for (const id of session.activeWorktreeIdsOnShutdown ?? []) {
    addWorkspaceSessionKeyForOwnerMap(ids, id)
  }
  for (const pages of Object.values(session.browserPagesByWorkspace ?? {})) {
    if (!Array.isArray(pages)) {
      continue
    }
    for (const page of pages) {
      addWorkspaceSessionKeyForOwnerMap(ids, page.worktreeId)
    }
  }
  for (const record of Object.values(session.sleepingAgentSessionsByPaneKey ?? {})) {
    // Sleeping agent records can prove a restored runtime workspace before its catalog answers.
    addWorkspaceSessionKeyForOwnerMap(ids, record.worktreeId)
  }
  return [...ids]
}

function buildRuntimeHostIdByWorkspaceSessionKey(
  slices: HostSessionSlices
): Record<string, ExecutionHostId> {
  const owners: Record<string, ExecutionHostId> = {}
  const ambiguous = new Set<string>()
  for (const [hostId, slice] of nonLocalHostSessionEntries(slices)) {
    for (const worktreeId of collectWorkspaceSessionKeysFromHostSession(slice)) {
      if (isFloatingWorkspaceId(worktreeId)) {
        continue
      }
      if (owners[worktreeId] && owners[worktreeId] !== hostId) {
        ambiguous.add(worktreeId)
        delete owners[worktreeId]
      } else if (!ambiguous.has(worktreeId)) {
        owners[worktreeId] = hostId
      }
    }
  }
  return owners
}

function serverSavedTerminalKeys(
  slices: HostSessionSlices,
  primaryHostBySessionKey: Readonly<Record<string, ExecutionHostId>>
): Set<string> {
  return new Set(
    nonLocalHostSessionEntries(slices).flatMap(([hostId, slice]) =>
      ownWorkspaceEntries(slice.tabsByWorktree)
        .filter(([key, tabs]) => tabs.length > 0 && primaryHostBySessionKey[key] === hostId)
        .map(([key]) => key)
    )
  )
}

export function listKnownRuntimeHostIds(
  repos: readonly Pick<Repo, 'connectionId' | 'executionHostId'>[]
): ExecutionHostId[] {
  return listKnownPartitionHostIds(repos, 'runtime')
}

/** Read SSH partitions separately: local plus ssh:<target> often represents one workspace split by older builds, not rival claimants (#12723). */
export function listKnownSshHostIds(
  repos: readonly Pick<Repo, 'connectionId' | 'executionHostId'>[]
): ExecutionHostId[] {
  return listKnownPartitionHostIds(repos, 'ssh')
}

function listKnownPartitionHostIds(
  repos: readonly Pick<Repo, 'connectionId' | 'executionHostId'>[],
  kind: 'ssh' | 'runtime'
): ExecutionHostId[] {
  const hostIds = new Set<ExecutionHostId>()
  for (const repo of repos) {
    const parsed = parseExecutionHostId(getRepoExecutionHostId(repo))
    if (parsed?.kind === kind) {
      hostIds.add(parsed.id)
    }
  }
  return [...hostIds]
}

export async function fetchWorkspaceSessionWithRuntimeHostOwners(
  api: SessionReadApi,
  repos: readonly Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>[],
  additionalRuntimeHostIds: readonly ExecutionHostId[] = [],
  /** Managed or SSH-tunnelled servers mapped to the SSH host they run on. */
  sshHostIdByRuntimeHostId: ReadonlyMap<ExecutionHostId, ExecutionHostId> = new Map()
): Promise<WorkspaceSessionHostRead> {
  const readPartition = async (hostId: ExecutionHostId): Promise<WorkspaceSessionState | null> => {
    try {
      return await api.get(hostId)
    } catch (err) {
      if (isBackendUnavailableError(err)) {
        throw err
      }
      console.warn(`[session] skipping unreadable host partition ${hostId}:`, err)
      return null
    }
  }
  const slices: HostSessionSlices = {
    [LOCAL_EXECUTION_HOST_ID]: await api.get()
  }
  // Read saved runtime session hosts before their repo catalogs hydrate.
  const runtimeHostIds = new Set<ExecutionHostId>([
    ...listKnownRuntimeHostIds(repos),
    ...additionalRuntimeHostIds
  ])
  if (api.listPureClientFrozen) {
    const eventsDuringRead = new Map<string, boolean>()
    const record = (envId: string, frozen: boolean): void =>
      void eventsDuringRead.set(envId, frozen)
    const stopLocal = onPureClientPartitionFrozenChanged(record)
    const stopIpc = (
      api.onPureClientFrozenChanged ??
      (typeof window !== 'undefined' ? window.api?.session?.onPureClientFrozenChanged : undefined)
    )?.(({ environmentId, frozen }) => record(environmentId, frozen))
    let frozenEnvs: string[] = []
    try {
      frozenEnvs = await api.listPureClientFrozen()
    } catch (err) {
      if (isBackendUnavailableError(err)) {
        throw err
      }
    } finally {
      // Detach before applying results so cold seeds are never re-recorded as live freezes.
      stopIpc?.()
      stopLocal()
    }
    for (const envId of frozenEnvs) {
      if (!eventsDuringRead.has(envId)) {
        setPureClientPartitionFrozen(envId, true, { coldStart: true })
      }
      runtimeHostIds.add(toRuntimeExecutionHostId(envId))
    }
    for (const [envId, frozen] of eventsDuringRead) {
      setPureClientPartitionFrozen(envId, frozen)
      if (frozen) {
        runtimeHostIds.add(toRuntimeExecutionHostId(envId))
      }
    }
  }
  const sshHostIds = new Set<ExecutionHostId>(listKnownSshHostIds(repos))
  for (const hostId of await listPersistedSshPartitionHostIds(api)) {
    sshHostIds.add(hostId)
  }
  const [, sshPartitions] = await Promise.all([
    Promise.all(
      [...runtimeHostIds].map(async (hostId) => {
        const slice = await readPartition(hostId)
        if (slice) {
          slices[hostId] = slice
        }
      })
    ),
    Promise.all(
      // Sort SSH partitions for deterministic same-ID adoption; catalog order changes on repo add/remove.
      [...sshHostIds].sort().map(async (hostId) => [hostId, await readPartition(hostId)] as const)
    )
  ])
  const merged = mergeWorkspaceSessionsWithHostShadow(api.arrange?.(slices) ?? slices)
  // Keep SSH out of rival contention splitting: local/ssh are often legacy halves of one workspace. Reunite afterwards, adopting empty session gaps instead of treating them as deletions (#12721).
  let session = merged.session
  // Widen contention evidence during SSH adoption, the only point those excluded partitions meet rival bare IDs.
  const attribution = sshPartitionCatalogAttribution(
    repos,
    sshPartitions,
    merged.contestedSessionKeys,
    workspacesHeldByManagedServers(slices, sshHostIdByRuntimeHostId)
  )
  const primaryHostBySessionKey = { ...merged.primaryHostBySessionKey }
  // Give excluded SSH partitions their own shadows so nonadopted rows survive the next write.
  const shadow: HostSessionSlices = { ...merged.shadow }
  for (const [hostId, slice] of sshPartitions) {
    const adoption = adoptStrandedHostPartitionSession(session, slice, {
      contestedSessionKeys: attribution.contestedSessionKeys,
      ownedSessionKeys: attribution.ownedSessionKeysByHostId.get(hostId),
      foreignSessionKeys: unownedSessionKeys(
        session,
        attribution.contestedSessionKeys,
        attribution.foreignSessionKeysByHostId.get(hostId)
      )
    })
    session = adoption.session
    if (slice) {
      const parked = partitionRowsTheWriteWontReturn(slice, adoption.adoptedWorkspaceIds)
      if (parked) {
        shadow[hostId] = parked
      }
    }
    for (const workspaceId of adoption.adoptedWorkspaceIds) {
      // Read-source ownership overrides local-residue merge results; return adopted SSH rows to their actual partition even without hydrated catalog proof (#12723).
      primaryHostBySessionKey[workspaceId] = hostId
    }
  }
  if (
    (session.activeWorktreeId && isPersonWorkspaceKey(session.activeWorktreeId)) ||
    (session.activeWorkspaceKey && isPersonWorkspaceKey(session.activeWorkspaceKey))
  ) {
    const normalizedWorktreeId =
      session.activeWorktreeId && isPersonWorkspaceKey(session.activeWorktreeId)
        ? homeOfPersonWorkspace(session.activeWorktreeId)
        : session.activeWorktreeId
    const normalizedWorkspaceKey =
      session.activeWorkspaceKey && isPersonWorkspaceKey(session.activeWorkspaceKey)
        ? homeOfPersonWorkspace(session.activeWorkspaceKey)
        : session.activeWorkspaceKey
    session = {
      ...session,
      activeWorktreeId: normalizedWorktreeId,
      activeWorkspaceKey: normalizedWorkspaceKey
    }
  }
  const hydratedMainOwnedSessionsByHost: Partial<Record<ExecutionHostId, WorkspaceSessionState>> = {
    [LOCAL_EXECUTION_HOST_ID]: slices[LOCAL_EXECUTION_HOST_ID]
  }
  for (const [hostId, slice] of sshPartitions) {
    if (slice) {
      hydratedMainOwnedSessionsByHost[hostId] = slice
    }
  }
  return {
    session: dedupeWorkspaceSessionBrowserWorkspaces(session),
    // Derive owners from surviving merged rows, never parked raw rows, or startup creates runtime placeholders for local winners.
    runtimeHostIdByWorkspaceSessionKey: buildRuntimeHostIdByWorkspaceSessionKey(merged.slices),
    contestedHostWorkspaceSessions: shadow,
    contestedPrimaryHostBySessionKey: primaryHostBySessionKey,
    serverSavedTerminalKeys: serverSavedTerminalKeys(merged.slices, primaryHostBySessionKey),
    hydratedRuntimeSessionHostIds: [...runtimeHostIds].filter((hostId) => slices[hostId]),
    hydratedMainOwnedSessionsByHost
  }
}

/** Include every stored SSH partition even without a repo; older mains lacking census fall back to catalog hosts. */
async function listPersistedSshPartitionHostIds(api: SessionReadApi): Promise<ExecutionHostId[]> {
  if (!api.listHostIds) {
    return []
  }
  try {
    return (await api.listHostIds()).filter(
      (hostId) => parseExecutionHostId(hostId)?.kind === 'ssh'
    )
  } catch (err) {
    if (isBackendUnavailableError(err)) {
      throw err
    }
    console.warn('[session] skipping the persisted partition census:', err)
    return []
  }
}

/** Exclude foreign keys and contested keys absent from assembled state. Without an existing read source, write would default unknown contested rows to local and re-split storage. Existing contested rows may gap-fill because their partition is retained. One-boot invisibility is preferable to moving/deleting persisted rows. */
function unownedSessionKeys(
  session: WorkspaceSessionState,
  contestedSessionKeys: ReadonlySet<string>,
  foreignSessionKeys: ReadonlySet<string> | undefined
): ReadonlySet<string> {
  if (contestedSessionKeys.size === 0) {
    return foreignSessionKeys ?? new Set<string>()
  }
  const unowned = new Set(foreignSessionKeys ?? [])
  const known = workspaceIdsNamedByPartition(session)
  for (const key of contestedSessionKeys) {
    if (!known.has(normalizeWorkspaceSessionKeyToWorkspaceId(key))) {
      unowned.add(key)
    }
  }
  return unowned
}
