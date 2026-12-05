import { providerRelayQuitting } from '../../provider-relay/app-provider-relays'
import { createAcpAgentConnection } from '../process/acp-agent-connection'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import type { AcpSharedServerSpec } from './acp-shared-server-key'
import type { AcpKeptServers } from './acp-shared-server-kept-servers'
import type { AcpSharedServer } from './acp-shared-server'
import type { AcpSharedServerPool } from './acp-shared-server-pool'
import { awaitWithAbort } from './acp-shared-server-process'
import type { AcpSharedServerRetirementGuard } from './acp-shared-server-retirement-guard'
import {
  antigravityRelayOwnershipEnabled,
  type AcpSharedServerPoolConfig
} from './acp-shared-server-start'
import type { AcpSharedServerProcess, AcpSharedServerRetireMode } from './acp-shared-server-types'

export function retirePoolServers(input: {
  servers: Map<string, AcpSharedServer>
  starting: Map<string, { spec: AcpSharedServerSpec; state: { retired: boolean } }>
  guard: AcpSharedServerRetirementGuard
  predicate: (spec: AcpSharedServerSpec) => boolean
  evictStart: (key: string) => void
}): void {
  for (const server of Array.from(input.servers.values())) {
    if (input.predicate(server.spec)) {
      server.drain()
    }
  }
  for (const [key, entry] of Array.from(input.starting.entries())) {
    if (!input.predicate(entry.spec)) {
      continue
    }
    entry.state.retired = true
    input.evictStart(key)
  }
  input.guard.drainMatching(input.predicate)
}

export function poolRetireScopeMatcher(
  scope: 'direct' | 'all'
): (spec: AcpSharedServerSpec) => boolean {
  return (spec) =>
    scope === 'direct'
      ? spec.loginRevision !== undefined
      : spec.accountKey !== undefined || spec.loginRevision !== undefined
}

export async function closeAllPoolServers(input: {
  starting: Iterable<{ promise: Promise<unknown> }>
  retiredStarts: Iterable<Promise<unknown>>
  waitForKept: () => Promise<void>
  servers: Iterable<AcpSharedServer>
  guard: AcpSharedServerRetirementGuard
  unprovenRelays: Iterable<AcpSharedServerProcess>
  removeAndForget: (server: AcpSharedServer) => void
}): Promise<boolean> {
  input.guard.wakeAll()
  await Promise.allSettled([
    ...Array.from(input.starting, (e) => e.promise),
    ...input.retiredStarts,
    input.waitForKept()
  ])
  const all = new Set([...input.servers, ...input.guard.allGuarded()])
  all.forEach((server) => {
    if (providerRelayQuitting()) {
      server.keep?.settleQuit()
    }
    input.removeAndForget(server)
  })
  const unproven = [...input.unprovenRelays]
  const results = await Promise.allSettled([
    ...[...all].map((server) => server.close()),
    ...unproven.map((managed) => managed.close().then((res) => res.root === 'exited'))
  ])
  all.forEach((server) => server.exited && input.guard.clearExited(server))
  return results.every((result) => result.status === 'fulfilled' && result.value === true)
}

export function handlePoolServerRetired(input: {
  server: AcpSharedServer
  mode: AcpSharedServerRetireMode
  guard: AcpSharedServerRetirementGuard
  kept: AcpKeptServers
  remove: (server: AcpSharedServer) => void
  stop: (server: AcpSharedServer) => void
}): void {
  const { server, mode } = input
  input.remove(server)
  if (server.exited) {
    input.kept.forget(server)
    return
  }
  const busy = server.hasActiveLeases || server.keep?.hasUnclaimedSessions()
  if (mode === 'drain' && busy) {
    input.guard.markDraining(server)
    return
  }
  input.guard.markRetired(server)
  if (!busy) {
    input.stop(server)
  }
}

export function handlePoolServerFreed(input: {
  server: AcpSharedServer
  poolClosed: boolean
  idleStopMs: number
  idleTimers: Map<AcpSharedServer, ReturnType<typeof setTimeout>>
  guard: AcpSharedServerRetirementGuard
  kept: AcpKeptServers
  remove: (server: AcpSharedServer) => void
  stop: (server: AcpSharedServer) => void
}): void {
  const { server } = input
  if (server.exited) {
    input.remove(server)
    input.kept.forget(server)
    input.guard.clearExited(server)
    return
  }
  server.keep?.settleQuit()
  if (providerRelayQuitting()) {
    return
  }
  const busy = server.hasActiveLeases || server.keep?.hasUnclaimedSessions()
  if ((server.retired || server.closed || input.poolClosed) && !busy) {
    input.stop(server)
    return
  }
  if (server.leases.size > 0 || input.idleTimers.has(server)) {
    return
  }
  const timer = setTimeout(() => {
    input.idleTimers.delete(server)
    if (server.leases.size === 0 && !server.exited && !providerRelayQuitting()) {
      input.kept.onIdle(server, () => input.stop(server))
    }
  }, input.idleStopMs)
  timer.unref?.()
  input.idleTimers.set(server, timer)
}

export async function openPoolKeptServer(input: {
  openKept: () => Promise<{ server: AcpSharedServer; workload: string } | null>
  signal?: AbortSignal
  relayOwnership?: boolean
  assertOpen: () => void
  onFreed: (server: AcpSharedServer) => void
}): Promise<{ server: AcpSharedServer; workload: string } | null> {
  const pending = input.openKept()
  let kept: { server: AcpSharedServer; workload: string } | null
  try {
    kept = await awaitWithAbort(pending, input.signal)
  } catch (error) {
    const settled = pending.then(
      (res) => res && input.onFreed(res.server),
      () => undefined
    )
    if (input.relayOwnership) {
      await settled
    }
    throw error
  }
  if (!kept) {
    return null
  }
  try {
    input.assertOpen()
  } catch (error) {
    input.onFreed(kept.server)
    throw error
  }
  return kept
}

export async function awaitPoolPendingStart(input: {
  promise: Promise<AcpSharedServer | null>
  signal?: AbortSignal
  relayOwnership?: boolean
  leave: () => void
  onFreed: (server: AcpSharedServer) => void
}): Promise<AcpSharedServer | null> {
  let left = false
  try {
    return await awaitWithAbort(input.promise, input.signal)
  } catch (error) {
    const freed = input.promise.then(
      (s) => s && input.onFreed(s),
      () => undefined
    )
    if (input.relayOwnership) {
      input.leave()
      left = true
      await freed
    }
    throw error
  } finally {
    if (!left) {
      input.leave()
    }
  }
}

export function resolvePoolForAdapter(
  deps: Pick<AcpStructuredSessionAdapterDeps, 'spec' | 'connect' | 'sharedServerPool'>,
  createPool: (config: AcpSharedServerPoolConfig) => AcpSharedServerPool
): AcpSharedServerPool | undefined {
  const pool =
    deps.sharedServerPool ??
    (deps.spec.sharedServer && deps.connect === createAcpAgentConnection
      ? createPool({ relayOwnership: antigravityRelayOwnershipEnabled(deps.spec.agent) })
      : undefined)
  pool?.watchRetire(deps.spec.launchAccount?.onSharedServersRetire)
  return pool
}
