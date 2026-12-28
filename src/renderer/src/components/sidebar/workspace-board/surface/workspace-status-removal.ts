import { z } from 'zod'
import {
  normalizeExecutionHostId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { WORKSPACE_STATUS_RELOCATION_CAPABILITY } from '#shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { pairingEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { Worktree } from '#shared/worktree/types'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { getRuntimeEnvironmentStatus } from '@/runtime/rpc/compatibility/runtime-compatibility-probe'
import {
  getRuntimeEnvironmentRevision,
  isRuntimeEnvironmentContinuationPending,
  resolveContinuedRuntimeEnvironmentRevision
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  resolveQualifiedIndexedFolderWorkspace,
  selectFolderWorkspaceOnHost
} from '@/store/workspaces/catalog/folder-workspace-record-index'
import { isRemovedRuntimeEnvironmentId } from '@/store/host-catalog/removed-runtime-host-rows'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { isStatusPersistencePending } from '@/store/slices/worktrees/metadata/worktree-meta-persist'
import { hostRouteForWorktreeOwner } from '@/store/slices/worktrees/listing/worktree-owner-target'
import { ownerHostDefinesStatus } from '@/store/workspaces/status/host-workspace-status-columns'
import {
  getActiveWebEnvironmentOrNull,
  workspaceStatusHostKey
} from '@/web/runtime/client/web-active-environment-ref'

const removalSchema = lazyZodSchema(() =>
  z.object({
    statusId: z.string().min(1),
    index: z.number().int().nonnegative(),
    target: z.string().min(1),
    cards: z.array(
      z.object({
        id: z.string().min(1),
        hostId: z.string(),
        pairedFolderHostId: z.string().optional(),
        identityKey: z.string().optional(),
        instanceId: z.string().optional(),
        createdAt: z.number().optional(),
        workspaceStatus: z.string().optional(),
        workspaceStatusRevision: z.number().int().nonnegative().optional(),
        attemptedTarget: z.string().optional(),
        operationId: z.string().uuid().optional(),
        runtimeOwnerEnvironmentId: z.string().optional(),
        environmentId: z.string().optional(),
        revision: z.number().optional()
      })
    )
  })
)

type Removal = z.infer<typeof removalSchema>
type Card = Removal['cards'][number]
export type PendingRemoval = Removal & { key: string; runtimes?: Map<string, string> }

// A second window opening the board must not retire a live writer's recovery record.
export async function withRemovalLock(removal: PendingRemoval, operation: () => Promise<void>) {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
  if (!locks || !removal.cards.length) {
    return operation()
  }
  return locks.request(removal.key, operation)
}

export function removalScope() {
  const scope = [workspaceStatusHostKey(), useAppStore.getState().activeOrcaProfileId]
  return `orca.board.pendingRemoval.v1:${JSON.stringify(scope)}:`
}

export function pendingRemovals(scope: string): PendingRemoval[] {
  const removals: PendingRemoval[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key?.startsWith(scope)) {
      continue
    }
    try {
      const parsed = removalSchema.safeParse(JSON.parse(localStorage.getItem(key) ?? 'null'))
      if (parsed.success) {
        removals.push({ ...parsed.data, key })
      }
    } catch {
      // An unreadable entry must not prevent recovery of the other columns.
    }
  }
  return removals
}

function needsMove(state: AppState, row: Worktree, statusId: string) {
  const web = getActiveWebEnvironmentOrNull('loaded')
  const ownsCatalog =
    web &&
    (row.runtimeOwnerEnvironmentId
      ? row.runtimeOwnerEnvironmentId === web.id
      : row.hostId === toRuntimeExecutionHostId(web.id))
  return ownsCatalog || !ownerHostDefinesStatus(state, row, statusId)
}

function owner(state: AppState, row: Worktree) {
  const { target, at } = hostRouteForWorktreeOwner(state, row.id, row.hostId ?? 'local')
  const web = getActiveWebEnvironmentOrNull('loaded')
  const environmentId = target.kind === 'environment' ? target.environmentId : web?.id
  if (!environmentId) {
    return {}
  }
  const revision =
    environmentId === web?.id
      ? (web.pairingRevision ?? web.createdAt)
      : getRuntimeEnvironmentRevision(pairingEnvironmentId(environmentId))
  if (revision === undefined) {
    throw new Error('Workspace pairing is unavailable')
  }
  const pairedFolderHostId =
    target.kind === 'environment' && parseWorkspaceKey(row.id)?.type === 'folder' ? at : undefined
  return { environmentId, revision, pairedFolderHostId }
}

export async function prepareRemoval(
  scope: string,
  statusId: string,
  index: number,
  target: string,
  rows: Worktree[]
): Promise<PendingRemoval | null> {
  const state = useAppStore.getState()
  const cards = rows
    .filter((row) => needsMove(state, row, statusId))
    .map((row) => ({
      id: row.id,
      hostId: row.hostId ?? 'local',
      identityKey: row.identity?.key,
      instanceId: row.instanceId,
      createdAt: row.createdAt,
      workspaceStatus: row.workspaceStatus,
      workspaceStatusRevision: row.workspaceStatusRevision,
      runtimeOwnerEnvironmentId: row.runtimeOwnerEnvironmentId,
      ...owner(state, row)
    }))
  const runtimes = new Map<string, string>()
  for (const id of new Set(cards.map((card) => card.environmentId))) {
    if (id) {
      const runtimeId = await relocationRuntime(id)
      if (!runtimeId) {
        return null
      }
      runtimes.set(id, runtimeId)
    }
  }
  const latest = useAppStore.getState()
  if (
    scope !== removalScope() ||
    latest.workspaceStatuses !== state.workspaceStatuses ||
    cards.some((card) => !sameOwner(latest, card))
  ) {
    throw new Error('Workspace catalog or owner changed')
  }
  return {
    key: `${scope}${createNonSecureContextUuid()}`,
    statusId,
    index,
    target,
    cards,
    runtimes
  }
}

async function relocationRuntime(id: string) {
  const status = await getRuntimeEnvironmentStatus(id, 15_000)
  return status.capabilities?.includes(WORKSPACE_STATUS_RELOCATION_CAPABILITY)
    ? status.runtimeId
    : undefined
}

function matchesPairing(card: Card) {
  if (!card.environmentId) {
    return true
  }
  const web = getActiveWebEnvironmentOrNull('loaded')
  if (card.environmentId === web?.id) {
    return card.revision === (web.pairingRevision ?? web.createdAt)
  }
  const id = pairingEnvironmentId(card.environmentId)
  if (
    isRemovedRuntimeEnvironmentId(
      card.environmentId,
      useAppStore.getState().removedRuntimeEnvironmentIds
    )
  ) {
    return false
  }
  const revision = resolveContinuedRuntimeEnvironmentRevision(id, card.revision)
  const current = getRuntimeEnvironmentRevision(id)
  if (current === undefined || isRuntimeEnvironmentContinuationPending(id, revision)) {
    throw new Error('Workspace pairing is not yet confirmed')
  }
  return card.revision !== undefined && revision === current
}

function sameOwner(state: AppState, card: Card) {
  const host = normalizeExecutionHostId(card.hostId)
  const row = host && state.getKnownWorktreeById(card.id, host)
  if (!row) {
    return false
  }
  const current = owner(state, row)
  const scope = parseWorkspaceKey(card.id)
  if (
    current.pairedFolderHostId !== card.pairedFolderHostId ||
    (scope?.type === 'folder' &&
      selectFolderWorkspaceOnHost(state, scope.folderWorkspaceId, host)?.connectionResolved ===
        false)
  ) {
    throw new Error('Cannot confirm the original folder workspace host')
  }
  return current.environmentId === card.environmentId && matchesPairing(card)
}

// Absence in a partially hydrated sidebar is not proof of deletion.
async function refreshCard(card: Card, reads: Map<string, Promise<boolean>>) {
  const state = useAppStore.getState()
  const host = normalizeExecutionHostId(card.hostId)
  if (!host) {
    return false
  }
  const scope = parseWorkspaceKey(card.id)
  const folder = scope?.type === 'folder'
  const repoId = getRepoIdFromWorktreeId(card.id)
  const listingHost = card.environmentId ? toRuntimeExecutionHostId(card.environmentId) : host
  const key = JSON.stringify([listingHost, folder ? null : repoId])
  let read = reads.get(key)
  if (!read) {
    read = folder
      ? state
          .fetchFolderWorkspaces({
            runtimeEnvironmentId: card.environmentId ?? null,
            requireAuthoritative: true,
            withGroups: true
          })
          .then(() => true)
      : state.fetchWorktrees(repoId, {
          executionHostId: listingHost,
          forceFresh: true,
          requireAuthoritative: true
        })
    reads.set(key, read)
  }
  if (!(await read) || !matchesPairing(card)) {
    return false
  }
  return (
    !folder ||
    resolveQualifiedIndexedFolderWorkspace(useAppStore.getState(), scope.folderWorkspaceId, host)
      .kind !== 'ambiguous'
  )
}

function sameAssignment(row: Worktree | undefined, card: Card) {
  return (
    !!row &&
    row.identity?.key === card.identityKey &&
    row.instanceId === card.instanceId &&
    row.createdAt === card.createdAt &&
    row.runtimeOwnerEnvironmentId === card.runtimeOwnerEnvironmentId &&
    (row.workspaceStatusRevision ?? 0) === (card.workspaceStatusRevision ?? 0) &&
    row.workspaceStatus === card.workspaceStatus
  )
}

function separateOwner(card: Card) {
  return !!card.environmentId && card.environmentId !== getActiveWebEnvironmentOrNull('loaded')?.id
}

function hasColumn(id: string) {
  return useAppStore.getState().committedWorkspaceStatuses.some((column) => column.id === id)
}

async function recoverCard(
  card: Card,
  reads: Map<string, Promise<boolean>>,
  probes: Map<string, Promise<string | undefined>>
) {
  const host = normalizeExecutionHostId(card.hostId)
  if (!host || !matchesPairing(card)) {
    return
  }
  const needsRead =
    (separateOwner(card) && card.attemptedTarget) ||
    !useAppStore.getState().getKnownWorktreeById(card.id, host)
  if (
    (needsRead && !(await refreshCard(card, reads))) ||
    isStatusPersistencePending(card.id, host)
  ) {
    throw new Error('Workspace listing is unavailable')
  }
  const state = useAppStore.getState()
  const row = state.getKnownWorktreeById(card.id, host)
  if (!row || !sameOwner(state, card)) {
    return
  }
  // A different writer can choose the same destination at the same revision.
  if (
    card.operationId &&
    row.workspaceStatusMoveId === card.operationId &&
    row.workspaceStatusRevision === (card.workspaceStatusRevision ?? 0) + 1
  ) {
    card = {
      ...card,
      ...(card.instanceId === undefined && card.identityKey === undefined
        ? { instanceId: row.instanceId, identityKey: row.identity?.key }
        : {}),
      attemptedTarget: row.workspaceStatus,
      workspaceStatus: row.workspaceStatus,
      workspaceStatusRevision: row.workspaceStatusRevision
    }
  }
  if (!sameAssignment(row, card)) {
    return
  }
  const id = card.environmentId
  if (!id) {
    return { card }
  }
  const probe = probes.get(id) ?? relocationRuntime(id)
  probes.set(id, probe)
  const runtimeId = await probe
  if (!runtimeId) {
    throw new Error('Workspace status relocation is unavailable')
  }
  return { card, runtimeId }
}

async function moveCard(
  removal: PendingRemoval,
  card: Card,
  target: string,
  update: AppState['updateWorktreeMeta']
) {
  const host = normalizeExecutionHostId(card.hostId)
  if (!host || !removal.key.startsWith(removalScope()) || !hasColumn(target)) {
    return false
  }
  const state = useAppStore.getState()
  const row = state.getKnownWorktreeById(card.id, host)
  if (!row || isStatusPersistencePending(card.id, host)) {
    return false
  }
  if (
    !sameOwner(state, card) ||
    !sameAssignment(row, card) ||
    !needsMove(state, row, card.workspaceStatus ?? removal.statusId)
  ) {
    return true
  }
  const relocationRuntimeId = card.environmentId && removal.runtimes?.get(card.environmentId)
  if (card.environmentId && !relocationRuntimeId) {
    return false
  }
  const result = await update(
    card.id,
    { workspaceStatus: target },
    {
      executionHostId: host,
      relocationRuntimeId,
      relocationId: card.operationId,
      shouldApply: (current) =>
        removal.key.startsWith(removalScope()) && sameAssignment(current, card)
    }
  )
  return result.ok && !isStatusPersistencePending(card.id, host)
}

export function saveRemoval({ key, statusId, index, target, cards }: PendingRemoval) {
  if (cards.length) {
    localStorage.setItem(key, JSON.stringify({ statusId, index, target, cards }))
  }
}

async function recoverCards(removal: PendingRemoval) {
  const reads = new Map<string, Promise<boolean>>()
  const probes = new Map<string, Promise<string | undefined>>()
  const results = await Promise.allSettled(
    removal.cards.map((card) => recoverCard(card, reads, probes))
  )
  const pending: Card[] = []
  const cards: Card[] = []
  const runtimes = new Map<string, string>()
  results.forEach((result, i) => {
    if (result.status === 'rejected') {
      pending.push(removal.cards[i])
    } else if (result.value) {
      const { card, runtimeId } = result.value
      cards.push(card)
      if (card.environmentId && runtimeId) {
        runtimes.set(card.environmentId, runtimeId)
      }
    }
  })
  return { removal: { ...removal, cards, runtimes }, pending }
}

async function dispatchMoves(
  removal: PendingRemoval,
  target: string,
  update: AppState['updateWorktreeMeta'],
  pending: Card[]
) {
  removal.cards = removal.cards.filter(
    (card) =>
      !card.attemptedTarget ||
      card.attemptedTarget !== card.workspaceStatus ||
      !hasColumn(card.attemptedTarget)
  )
  const remote = removal.cards.some(separateOwner)
  if (remote) {
    removal.cards = removal.cards.map((card) =>
      separateOwner(card)
        ? {
            ...card,
            attemptedTarget: target,
            operationId: card.operationId ?? createNonSecureContextUuid()
          }
        : card
    )
    saveRemoval({ ...removal, target, cards: [...pending, ...removal.cards] })
  }
  const results = await Promise.allSettled(
    removal.cards.map((card) => moveCard(removal, card, target, update))
  )
  if (!removal.key.startsWith(removalScope())) {
    return 'done'
  }
  const confirmed =
    !remote || ((await useAppStore.getState().refreshWorkspaceStatuses()) && hasColumn(target))
  if (!removal.key.startsWith(removalScope())) {
    return 'done'
  }
  removal.cards.forEach((card, i) => {
    const result = results[i]
    if (result.status === 'rejected' || !result.value || (!confirmed && separateOwner(card))) {
      pending.push(card)
    }
  })
  if (pending.length) {
    saveRemoval({ ...removal, target, cards: pending })
    return 'retry'
  }
  localStorage.removeItem(removal.key)
  return 'done'
}

export async function finishRemoval(
  removal: PendingRemoval,
  update: AppState['updateWorktreeMeta'],
  refresh: boolean
) {
  if (!removal.key.startsWith(removalScope())) {
    return 'done'
  }
  let pending: Card[] = []
  if (refresh && removal.cards.length) {
    const saved = localStorage.getItem(removal.key)
    if (!saved) {
      return 'done'
    }
    const restored = { ...removalSchema.parse(JSON.parse(saved)), key: removal.key }
    const recovered = await recoverCards(restored)
    removal = recovered.removal
    pending = recovered.pending
  }
  if (
    (refresh || removal.cards.some(separateOwner)) &&
    !(await useAppStore.getState().refreshWorkspaceStatuses())
  ) {
    return 'retry'
  }
  if (!removal.key.startsWith(removalScope())) {
    return 'done'
  }
  if (hasColumn(removal.statusId)) {
    // An interrupted request may still arrive after this snapshot. Only a settled write is final.
    if (!refresh && removal.cards.length) {
      localStorage.removeItem(removal.key)
    }
    return 'present'
  }
  if (!removal.cards.length && !pending.length) {
    if (refresh) {
      localStorage.removeItem(removal.key)
    }
    return 'done'
  }
  const columns = useAppStore.getState().committedWorkspaceStatuses
  const target = hasColumn(removal.target)
    ? removal.target
    : columns[Math.min(removal.index, columns.length - 1)]?.id
  return target ? dispatchMoves(removal, target, update, pending) : 'retry'
}
