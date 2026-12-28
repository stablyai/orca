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
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { tryRuntimeTargetForWorktreeOwner } from '@/store/slices/worktrees/listing/worktree-owner-target'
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
        identityKey: z.string().optional(),
        instanceId: z.string().optional(),
        createdAt: z.number().optional(),
        workspaceStatus: z.string().optional(),
        runtimeOwnerEnvironmentId: z.string().optional(),
        environmentId: z.string().optional(),
        revision: z.number().optional()
      })
    )
  })
)

type Removal = z.infer<typeof removalSchema>
type Card = Removal['cards'][number]
export type PendingRemoval = Removal & { key: string }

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
  const target = tryRuntimeTargetForWorktreeOwner(state, row.id, row.hostId ?? 'local')
  if (!target) {
    throw new Error('Workspace owner is unavailable')
  }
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
  return { environmentId, revision }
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
      runtimeOwnerEnvironmentId: row.runtimeOwnerEnvironmentId,
      ...owner(state, row)
    }))
  const environments = new Set(cards.map((card) => card.environmentId))
  for (const id of environments) {
    if (
      id &&
      !(await runtimeEnvironmentSupportsCapability(
        id,
        WORKSPACE_STATUS_RELOCATION_CAPABILITY,
        15_000
      ))
    ) {
      return null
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
  return { key: `${scope}${createNonSecureContextUuid()}`, statusId, index, target, cards }
}

function sameOwner(state: AppState, card: Card) {
  const host = normalizeExecutionHostId(card.hostId)
  const row = host && state.getKnownWorktreeById(card.id, host)
  if (!row) {
    return false
  }
  const current = owner(state, row)
  return current.environmentId === card.environmentId && current.revision === card.revision
}

async function moveCard(
  removal: PendingRemoval,
  card: Card,
  target: string,
  update: AppState['updateWorktreeMeta']
) {
  const state = useAppStore.getState()
  const host = normalizeExecutionHostId(card.hostId)
  const row = host && state.getKnownWorktreeById(card.id, host)
  if (!host || !row || !removal.key.startsWith(removalScope())) {
    return false
  }
  if (!sameOwner(state, card) || !needsMove(state, row, removal.statusId)) {
    return true
  }
  const result = await update(
    card.id,
    { workspaceStatus: target },
    {
      executionHostId: host,
      shouldApply: (current) =>
        removal.key.startsWith(removalScope()) &&
        !!current &&
        current.identity?.key === card.identityKey &&
        current.instanceId === card.instanceId &&
        current.createdAt === card.createdAt &&
        current.runtimeOwnerEnvironmentId === card.runtimeOwnerEnvironmentId &&
        current.workspaceStatus === card.workspaceStatus
    }
  )
  return result.ok
}

export async function finishRemoval(
  removal: PendingRemoval,
  update: AppState['updateWorktreeMeta'],
  refresh: boolean
) {
  if (!removal.key.startsWith(removalScope())) {
    return 'done'
  }
  if (refresh && removal.cards.length) {
    const saved = localStorage.getItem(removal.key)
    if (!saved) {
      return 'done'
    }
    removal = { ...removalSchema.parse(JSON.parse(saved)), key: removal.key }
  }
  if (refresh && !(await useAppStore.getState().refreshWorkspaceStatuses())) {
    return 'retry'
  }
  if (!removal.key.startsWith(removalScope())) {
    return 'done'
  }
  const columns = useAppStore.getState().committedWorkspaceStatuses
  if (columns.some((column) => column.id === removal.statusId)) {
    if (removal.cards.length) {
      localStorage.removeItem(removal.key)
    }
    return 'present'
  }
  const target =
    columns.find((column) => column.id === removal.target)?.id ??
    columns[Math.min(removal.index, columns.length - 1)]?.id
  if (!target) {
    return 'retry'
  }
  const results = await Promise.allSettled(
    removal.cards.map((card) => moveCard(removal, card, target, update))
  )
  const cards = removal.cards.filter((_, i) => {
    const result = results[i]
    return result.status === 'rejected' || !result.value
  })
  if (cards.length && localStorage.getItem(removal.key)) {
    const { key, ...data } = removal
    localStorage.setItem(key, JSON.stringify({ ...data, target, cards }))
    return 'retry'
  }
  if (removal.cards.length) {
    localStorage.removeItem(removal.key)
  }
  return 'done'
}
