import { waitForPromiseWithSignal } from '../../../../src/shared/concurrency/abort-signal-reason'
import {
  WORKTREE_PS_PAGED_LIMIT,
  WORKTREE_PS_PAGE_MAX_BYTES,
  WORKTREE_PS_PAGES_RUNTIME_CAPABILITY
} from '../../../../src/shared/worktree/catalog/worktree-catalog-pages'
import { readViewBase } from '../../query/host-read-client'
import { decodeHostStatusReply, hostConnectionEpoch } from '../../query/host-status-query'
import { hostStatusProbe } from '../../transport/connection/host-status-probe-operations'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

type PageCapability =
  | { kind: 'present'; runtimeId: string; invalidate: () => void }
  | { kind: 'absent' }
  | { kind: 'unknown'; cause: 'undecodable' | 'timeout' | 'transport' | 'routed' }

type Probe = { startedAt: number; answer: Promise<PageCapability>; retryable: boolean }
const probes = new WeakMap<RpcClient, { epoch: string; newest?: Probe }>()
const PROBE_TIMEOUT_MS = 10_000

export function worktreePageStart(afterSnapshotId: string | null = null) {
  return {
    limit: WORKTREE_PS_PAGED_LIMIT,
    afterSnapshotId,
    acceptRowDelta: true as const,
    page: { reader: 'host-list' as const, maxBytes: WORKTREE_PS_PAGE_MAX_BYTES }
  }
}

function routeAuthority(client: RpcClient, params: unknown) {
  const seen = new Set<RpcClient>()
  let current = readViewBase(client)
  while (seen.size < 8 && !seen.has(current)) {
    seen.add(current)
    const route = current.requestRoute?.(params)
    if (!route) {
      return { target: current, intermediary: undefined, indirect: false }
    }
    if (route.intermediary) {
      return {
        target: readViewBase(route.client),
        intermediary: readViewBase(route.intermediary),
        indirect: true
      }
    }
    current = readViewBase(route.client)
  }
  return { target: current, intermediary: undefined, indirect: true }
}

export async function readWorktreePageCapability(
  client: RpcClient,
  signal: AbortSignal,
  afterAnomaly = -Infinity
): Promise<PageCapability> {
  const status = routeAuthority(client, undefined)
  const catalog = routeAuthority(client, worktreePageStart())
  const base = catalog.target
  const epoch = hostConnectionEpoch(base)
  if (status.indirect || catalog.indirect || status.target !== base) {
    return { kind: 'unknown', cause: 'routed' }
  }
  let entry = probes.get(base)
  if (!entry || entry.epoch !== epoch) {
    entry = { epoch }
    probes.set(base, entry)
  }
  const owner = entry
  if (owner.newest && !owner.newest.retryable && owner.newest.startedAt > afterAnomaly) {
    return waitForPromiseWithSignal(owner.newest.answer, signal)
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
  const startedAt = performance.now()
  const answer: Promise<PageCapability> = (async (): Promise<PageCapability> => {
    try {
      const reply = await waitForPromiseWithSignal(
        hostStatusProbe.request(client, undefined, {
          signal: controller.signal,
          timeoutMs: PROBE_TIMEOUT_MS,
          failWhenDisconnected: true
        }),
        controller.signal
      )
      const capabilities = decodeHostStatusReply(reply)?.status?.capabilities
      if (!capabilities || !reply.ok) {
        return { kind: 'unknown', cause: 'undecodable' }
      }
      if (!capabilities.includes(WORKTREE_PS_PAGES_RUNTIME_CAPABILITY)) {
        return { kind: 'absent' }
      }
      const runtimeId = reply._meta?.runtimeId
      if (!runtimeId) {
        return { kind: 'unknown', cause: 'undecodable' }
      }
      return {
        kind: 'present',
        runtimeId,
        invalidate: () => {
          if (
            probes.get(base) === owner &&
            owner.newest === probe &&
            hostConnectionEpoch(base) === epoch
          ) {
            probe.retryable = true
          }
        }
      }
    } catch {
      return { kind: 'unknown', cause: controller.signal.aborted ? 'timeout' : 'transport' }
    } finally {
      clearTimeout(timeout)
    }
  })().then((decision) => {
    // An older shared probe may finish after a post-anomaly probe has superseded it.
    probe.retryable = decision.kind === 'unknown'
    return owner.newest === probe ? decision : (owner.newest?.answer ?? decision)
  })
  const probe: Probe = { startedAt, answer, retryable: false }
  owner.newest = probe
  return waitForPromiseWithSignal(answer, signal)
}

let nextClientId = 0
const clientIds = new WeakMap<RpcClient, number>()

function identifyClient(client: RpcClient, epoch: string): string {
  let id = clientIds.get(client)
  if (id === undefined) {
    id = ++nextClientId
    clientIds.set(client, id)
  }
  return `${id}:${epoch}`
}

export function pageConnectionStamp(
  client: RpcClient,
  params: unknown = worktreePageStart()
): string {
  const { target, intermediary, indirect } = routeAuthority(client, params)
  const resolved = identifyClient(target, hostConnectionEpoch(target))
  if (!indirect) {
    return resolved
  }
  return JSON.stringify([
    resolved,
    intermediary && identifyClient(intermediary, hostConnectionEpoch(intermediary))
  ])
}
