import { awaitDaemonValueWithinCallerDeadline } from '../../launch/daemon-request-deadline'
import type { IPtyProvider, PtyRoute } from '../../../providers/pty/provider-contract'
import type { PtyProcessInfo } from '../../../providers/pty/process-info'
import type { DaemonSessionOwnerResolution } from './daemon-session-owner-resolution'
import { TerminalSessionOwnerUnverifiedError } from '../../protocol/daemon-errors'
import { chooseSessionOwner, type OwnerCandidate } from './daemon-session-owner-choice'
import { randomUUID } from 'node:crypto'
import { worktreePtyOwnership } from '../../../providers/pty/worktree-ownership'

export type ProviderInventory<T> = {
  provider: T
  processes: PtyProcessInfo[] | null
  failure?: { error: unknown }
}

export type OwnerInventory<T extends IPtyProvider> = {
  candidatesBySessionId: Map<string, OwnerCandidate<T>[]>
  complete: boolean
  epoch: number
  failure?: { error: unknown }
}

const FAILED_PROVIDER_COOLDOWN_MS = 1_000

export async function withinInventoryDeadline<T>(
  pending: Promise<T>,
  deadlineMs?: number
): Promise<T> {
  if (deadlineMs === undefined) {
    return pending
  }
  const result = await awaitDaemonValueWithinCallerDeadline(pending, deadlineMs)
  if (!result.completed || Date.now() >= deadlineMs) {
    throw new TerminalSessionOwnerUnverifiedError('inventory deadline')
  }
  return result.value
}

export function readDaemonOwnerInventory<T extends IPtyProvider>(args: {
  providers: readonly T[]
  deadlineMs: number
  retryFailedProviders: boolean
  cooldowns: Map<T, number>
  isCurrent: () => boolean
  isGone?: (provider: T, error: unknown) => boolean
  forget: (provider: T) => void
}): Promise<ProviderInventory<T>[]> {
  const { providers, cooldowns, deadlineMs } = args
  return Promise.all(
    providers.map(async (provider): Promise<ProviderInventory<T>> => {
      if (!args.retryFailedProviders && (cooldowns.get(provider) ?? 0) > Date.now()) {
        return { provider, processes: null }
      }
      cooldowns.delete(provider)
      try {
        return { provider, processes: await provider.listProcesses({ deadlineMs }) }
      } catch (error) {
        // A provider proven gone owns nothing; leaving it would keep every attach unverifiable.
        if (args.isGone?.(provider, error)) {
          args.forget(provider)
          return { provider, processes: [] }
        }
        if (args.isCurrent() && providers.includes(provider)) {
          cooldowns.set(provider, Date.now() + FAILED_PROVIDER_COOLDOWN_MS)
        }
        return { provider, processes: null, failure: { error } }
      }
    })
  )
}

const inventorySourceIds = new WeakMap<IPtyProvider, string>()

function inventorySourceId(provider: IPtyProvider): string {
  const existing = inventorySourceIds.get(provider)
  if (existing) {
    return existing
  }
  const id = randomUUID()
  inventorySourceIds.set(provider, id)
  return id
}

export function indexDaemonOwnerInventory<T extends IPtyProvider>(
  entries: ProviderInventory<T>[],
  epoch: number,
  currentEpoch: number,
  routes: Map<string, IPtyProvider>,
  incarnations: Map<string, string | undefined>,
  uniqueOwners: Map<string, T>,
  recordedRoutes: ReadonlyMap<string, PtyRoute>,
  replaceEstablishedRoutes = false
): OwnerInventory<T> {
  const candidatesBySessionId = new Map<string, OwnerCandidate<T>[]>()
  if (epoch !== currentEpoch) {
    return {
      candidatesBySessionId,
      complete: false,
      epoch,
      failure: entries.find((entry) => entry.failure)?.failure
    }
  }
  let complete = true
  for (const entry of entries) {
    if (!entry.processes) {
      complete = false
      continue
    }
    for (const process of entry.processes) {
      const candidates = candidatesBySessionId.get(process.id) ?? []
      candidates.push({ provider: entry.provider, process })
      candidatesBySessionId.set(process.id, candidates)
    }
  }
  const inventory = {
    candidatesBySessionId,
    complete,
    epoch,
    failure: entries.find((entry) => entry.failure)?.failure
  }
  uniqueOwners.clear()
  for (const id of incarnations.keys()) {
    if ((!complete || !candidatesBySessionId.has(id)) && !routes.get(id)?.hasPty?.(id)) {
      incarnations.delete(id)
    }
  }
  if (complete) {
    for (const [sessionId, candidates] of candidatesBySessionId) {
      const route = routes.get(sessionId)
      const incarnation = incarnations.get(sessionId)
      const recorded = recordedRoutes.get(sessionId)
      let owner
      if (candidates.length === 1) {
        owner = candidates[0]
        uniqueOwners.set(sessionId, owner.provider)
      } else if (
        incarnation &&
        route &&
        (route.hasPty?.(sessionId) ??
          (recorded?.provider === route && recorded.incarnationId === incarnation))
      ) {
        // Providers without attachment lookup can still have an explicitly recorded display route.
        owner = candidates.find(
          (candidate) =>
            candidate.provider === route && candidate.process.incarnationId === incarnation
        )
      }
      if (owner && (!route || route === owner.provider || replaceEstablishedRoutes)) {
        routes.set(sessionId, owner.provider)
        incarnations.set(sessionId, owner.process.incarnationId)
      } else {
        // Inventory ambiguity revokes generation proof, not established input authority.
        incarnations.delete(sessionId)
      }
    }
  }
  return inventory
}

function selectInventoryOwner<T>(
  candidates: readonly OwnerCandidate<T>[],
  complete: boolean,
  expectedIncarnationId?: string,
  expectedIncarnationIsAuthoritative = false
): OwnerCandidate<T> | undefined {
  const owner = chooseSessionOwner({
    candidates,
    inventoryComplete: complete,
    expectedIncarnationId,
    expectedIncarnationIsAuthoritative
  })
  if (!owner || (expectedIncarnationId && owner.process.incarnationId === expectedIncarnationId)) {
    return owner
  }
  return candidates.every(({ process }) => process.incarnationId === owner.process.incarnationId)
    ? owner
    : undefined
}

export function resolveDaemonInventoryOwner<T extends IPtyProvider>(
  inventory: OwnerInventory<T>,
  sessionId: string,
  hasProviders: boolean,
  recordRoute: (id: string, provider: T, incarnationId?: string) => void,
  expectedIncarnationId?: string,
  expectedIncarnationIsAuthoritative = false
): DaemonSessionOwnerResolution<T> {
  const candidates = inventory.candidatesBySessionId.get(sessionId) ?? []
  const owner = selectInventoryOwner(
    candidates,
    inventory.complete,
    expectedIncarnationId,
    expectedIncarnationIsAuthoritative
  )
  if (owner) {
    recordRoute(sessionId, owner.provider, owner.process.incarnationId)
    return { kind: 'owner', provider: owner.provider }
  }
  return inventory.complete && candidates.length === 0 && hasProviders
    ? { kind: 'absent' }
    : { kind: 'unknown' }
}

export function resolveDaemonInventoryTerminationOwner<T extends IPtyProvider>(
  inventory: OwnerInventory<T>,
  sessionId: string,
  hasProviders: boolean,
  recordRoute: (id: string, provider: T, incarnationId?: string) => void,
  incarnationId: string
) {
  const resolution = resolveDaemonInventoryOwner(
    inventory,
    sessionId,
    hasProviders,
    recordRoute,
    incarnationId,
    true
  )
  const candidates = inventory.candidatesBySessionId.get(sessionId) ?? []
  return resolution.kind === 'unknown' &&
    inventory.complete &&
    candidates.length > 0 &&
    candidates.every(
      ({ process }) => process.incarnationId && process.incarnationId !== incarnationId
    )
    ? { kind: 'replaced' as const }
    : resolution
}

export function selectListedDaemonProcesses<T extends IPtyProvider>(
  inventory: OwnerInventory<T>,
  routes: ReadonlyMap<string, IPtyProvider>,
  incarnations: ReadonlyMap<string, string | undefined>,
  opts?: Parameters<IPtyProvider['listProcesses']>[0]
): PtyProcessInfo[] {
  if (!inventory.complete) {
    throw new TerminalSessionOwnerUnverifiedError('incomplete inventory')
  }
  const processes: PtyProcessInfo[] = []
  const ownsWorktree = opts?.worktreeId ? worktreePtyOwnership(opts.worktreeId) : undefined
  const ptyIds = opts?.ptyIds ? new Set(opts.ptyIds) : undefined
  for (const [sessionId, candidates] of inventory.candidatesBySessionId) {
    if (
      (ptyIds && !ptyIds.has(sessionId)) ||
      (ownsWorktree && !candidates.some(({ process }) => ownsWorktree(process)))
    ) {
      continue
    }
    const routed = routes.get(sessionId)
    const incarnationId = incarnations.get(sessionId)
    const candidate = selectInventoryOwner(
      candidates,
      inventory.complete,
      incarnationId,
      Boolean(incarnationId)
    )
    const owner = candidate?.provider === routed ? candidate : undefined
    if (opts?.includeUnrouted) {
      processes.push(
        ...candidates.map((candidate) => ({
          ...candidate.process,
          inventorySourceId: inventorySourceId(candidate.provider),
          ...(owner ? { routed: candidate === owner } : {})
        }))
      )
      continue
    }
    // Omitting an ambiguous id is false exit proof; either candidate could misstate route authority.
    if (
      !owner ||
      (ownsWorktree &&
        (!ownsWorktree(owner.process) ||
          candidates.some((candidate) => candidate !== owner && ownsWorktree(candidate.process))))
    ) {
      throw new TerminalSessionOwnerUnverifiedError(sessionId)
    }
    processes.push(owner.process)
  }
  return processes
}
