import * as serverKey from './acp-shared-server-key'
import type { AcpSharedServer } from './acp-shared-server'
import { awaitWithAbort } from './acp-shared-server-process'
import type * as serverTypes from './acp-shared-server-types'

export type SharedRefreshIdentity = {
  accountKey: string | undefined
  launch: serverTypes.AcpSharedServerOpenInput['launch']
  credentialStoreKey: string | undefined
  isolatedProfile: boolean
}

export function buildSharedServerRefreshCallback(
  input: serverTypes.AcpSharedServerOpenInput,
  current: SharedRefreshIdentity
): (() => Promise<SharedRefreshIdentity>) | undefined {
  if (input.refreshLaunch) {
    const refreshLaunch = input.refreshLaunch
    return async () => {
      const next = await refreshLaunch()
      return {
        accountKey: next.accountKey,
        launch: next.launch,
        credentialStoreKey: next.credentialStoreKey ?? current.credentialStoreKey,
        isolatedProfile: serverKey.isLaunchIsolatedProfile(next.launch, next.isolatedProfile)
      }
    }
  }
  if (input.refreshAccountKey) {
    const refreshAccountKey = input.refreshAccountKey
    return async () => ({
      accountKey: await refreshAccountKey(),
      launch: current.launch,
      credentialStoreKey: current.credentialStoreKey,
      isolatedProfile: current.isolatedProfile
    })
  }
  return undefined
}

export async function awaitStartedSharedServer<
  TPending extends { promise: Promise<AcpSharedServer | null> }
>(
  entry: TPending,
  specKey: string,
  input: serverTypes.AcpSharedServerOpenInput,
  relayOwnership: boolean | undefined,
  onLeaveStart: (key: string, entry: TPending) => void,
  onFreed: (server: AcpSharedServer) => void
): Promise<AcpSharedServer | null> {
  let waitedForStart = false
  try {
    return await awaitWithAbort(entry.promise, input.signal)
  } catch (error) {
    const freed = entry.promise.then(
      (s) => s && onFreed(s),
      () => undefined
    )
    if (relayOwnership) {
      onLeaveStart(specKey, entry)
      waitedForStart = true
      await freed
    }
    throw error
  } finally {
    if (!waitedForStart) {
      onLeaveStart(specKey, entry)
    }
  }
}

export async function runTrackedLaunchRefresh<T>(
  tracker: { get: () => Promise<unknown> | null; set: (next: Promise<unknown> | null) => void },
  fn: () => Promise<T>
): Promise<T> {
  const run = fn()
  tracker.set(run)
  try {
    return await run
  } finally {
    if (tracker.get() === run) {
      tracker.set(null)
    }
  }
}

export type SharedStartEntry = {
  promise: Promise<AcpSharedServer | null>
  spec: serverKey.AcpSharedServerSpec
  state: { waiters: number; retired: boolean }
}

export async function joinOrStartSharedServer(
  starting: Map<string, SharedStartEntry>,
  spec: serverKey.AcpSharedServerSpec,
  input: serverTypes.AcpSharedServerOpenInput,
  relayOwnership: boolean | undefined,
  startServer: (state: { waiters: number; retired: boolean }) => Promise<AcpSharedServer | null>,
  onLeaveStart: (key: string, entry: SharedStartEntry) => void,
  onFreed: (server: AcpSharedServer) => void
): Promise<{
  server: AcpSharedServer | null
  entry: SharedStartEntry
  joinedExistingStart: boolean
}> {
  let entry = starting.get(spec.key)
  const joinedExistingStart = entry !== undefined
  if (entry) {
    entry.state.waiters += 1
  } else {
    const state = { waiters: 1, retired: false }
    const promise = startServer(state).finally(() => {
      if (starting.get(spec.key)?.promise === promise) {
        starting.delete(spec.key)
      }
    })
    entry = { promise, spec, state }
    starting.set(spec.key, entry)
  }
  const server = await awaitStartedSharedServer(
    entry,
    spec.key,
    input,
    relayOwnership,
    onLeaveStart,
    onFreed
  )
  return { server, entry, joinedExistingStart }
}

export function handleSharedServerRetired(
  server: AcpSharedServer,
  mode: serverTypes.AcpSharedServerRetireMode,
  remove: (s: AcpSharedServer) => void,
  markDraining: (s: AcpSharedServer) => void,
  markRetired: (s: AcpSharedServer) => void,
  stopServer: (s: AcpSharedServer) => void
): void {
  remove(server)
  if (server.exited) {
    return
  }
  if (mode === 'drain' && server.hasActiveLeases) {
    markDraining(server)
    return
  }
  markRetired(server)
  if (!server.hasActiveLeases) {
    stopServer(server)
  }
}

export function handleSharedServerFreed(
  server: AcpSharedServer,
  poolClosed: boolean,
  remove: (s: AcpSharedServer) => void,
  clearExited: (s: AcpSharedServer) => void,
  stopServer: (s: AcpSharedServer) => void,
  scheduleIdleStop: (s: AcpSharedServer) => void
): void {
  if (server.exited) {
    remove(server)
    clearExited(server)
    return
  }
  if ((server.retired || server.closed || poolClosed) && !server.hasActiveLeases) {
    stopServer(server)
    return
  }
  scheduleIdleStop(server)
}

export async function closeAllSharedPoolServers(
  specResolver: { closeAll: () => Promise<void> },
  starting: Map<string, SharedStartEntry>,
  retiredStarts: Set<Promise<unknown>>,
  servers: Map<string, AcpSharedServer>,
  allGuarded: () => Iterable<AcpSharedServer>,
  unprovenRelays: Set<serverTypes.AcpUnprovenRelayOwner>,
  remove: (s: AcpSharedServer) => void,
  clearExited: (s: AcpSharedServer) => void
): Promise<boolean> {
  await Promise.allSettled([
    specResolver.closeAll(),
    ...[...starting.values()].map((entry) => entry.promise),
    ...retiredStarts
  ])
  const all = new Set([...servers.values(), ...allGuarded()])
  all.forEach(remove)
  const results = await Promise.allSettled([
    ...[...all].map((server) => server.close()),
    ...[...unprovenRelays].map((owner) => owner.close())
  ])
  all.forEach((server) => server.exited && clearExited(server))
  return results.every((result) => result.status === 'fulfilled' && result.value === true)
}

export function retireMatchingSharedPoolServers(
  servers: Map<string, AcpSharedServer>,
  starting: Map<string, SharedStartEntry>,
  predicate: (spec: serverKey.AcpSharedServerSpec) => boolean,
  evictStart: (key: string, entry: SharedStartEntry) => void,
  drainGuarded: (predicate: (spec: serverKey.AcpSharedServerSpec) => boolean) => void
): void {
  for (const server of Array.from(servers.values())) {
    if (predicate(server.spec)) {
      server.drain(true)
    }
  }
  for (const [key, entry] of Array.from(starting.entries())) {
    if (!predicate(entry.spec)) {
      continue
    }
    entry.state.retired = true
    evictStart(key, entry)
  }
  drainGuarded(predicate)
}

export function evictSharedPoolStart(
  relayOwnership: boolean | undefined,
  starting: Map<string, SharedStartEntry>,
  retiredStarts: Set<Promise<unknown>>,
  key: string,
  entry: SharedStartEntry
): void {
  if (relayOwnership) {
    return
  }
  if (starting.get(key) === entry) {
    starting.delete(key)
  }
  const pending = entry.promise.catch(() => null)
  retiredStarts.add(pending)
  void pending.finally(() => retiredStarts.delete(pending))
}

import type { AcpSharedServerRetirementGuard } from './acp-shared-server-retirement-guard'

export async function resolveNextPoolOpenIdentity(
  guard: AcpSharedServerRetirementGuard,
  open: Parameters<AcpSharedServerRetirementGuard['refreshOpen']>[0],
  input: serverTypes.AcpSharedServerOpenInput,
  current: SharedRefreshIdentity,
  readLoginRevision: () => number | undefined,
  assertOpen: () => void
): Promise<SharedRefreshIdentity> {
  return guard.refreshOpen(
    open,
    current,
    readLoginRevision,
    input.refreshLaunch || input.refreshAccountKey
      ? buildSharedServerRefreshCallback(input, current)
      : undefined,
    assertOpen,
    input.signal
  )
}
