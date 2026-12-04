// Whose answer a host's bot list may publish. A read belongs to the lifetime it started in: the key's fence epoch,
// the client the connection owner registered for the paired host, and that connection's epoch. Removing a host,
// replacing its client or reconnecting ends every lifetime started before, so a late answer publishes nothing.
import { hostConnectionEpoch } from '../query/host-status-query'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { baseRpcClientOf } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'

/** A host's bots key: `pairedHostId\nexecutionHostId`, or a bare id for one computer's own screen. */
function pairedHostIdOf(key: string): string | undefined {
  const newline = key.indexOf('\n')
  return newline === -1 ? undefined : key.slice(0, newline)
}

function executionHostIdOf(key: string): string | undefined {
  const newline = key.indexOf('\n')
  return newline === -1 ? undefined : key.slice(newline + 1)
}

/** The lifetime a read of `key` started in, captured before its first await. */
export type HostBotsLifetime = {
  key: string
  pairedHostId: string | undefined
  fenceEpoch: number
  /** The client the connection owner registered for the paired host (or the read's own connection). */
  owner: RpcClient
  /** The owner connection's `generation:lastConnectedAt` when the read started. */
  connection: string
}

/** Thrown from a read's `beforeSend` once its lifetime ended: nothing goes on the wire. */
export class HostBotsLifetimeEnded extends Error {
  constructor() {
    super('host bots read outlived its connection')
  }
}

type Fence = { epoch: number; acceptedSeq: number }

const fences = new Map<string, Fence>()
const owners = new Map<string, RpcClient>()
/** Removed paired hosts and relayed servers, newest last; a recreated fence of one still fails. */
const tombstones = new Map<string, true>()
const TOMBSTONES_MAX = 32
const droppedListeners = new Set<(key: string) => void>()
let readSeq = 0

const pairedTombstone = (pairedHostId: string): string => `p\n${pairedHostId}`
const serverTombstone = (pairedHostId: string, serverId: string): string =>
  `s\n${pairedHostId}\n${serverId}`

function tombstone(id: string): void {
  tombstones.delete(id)
  tombstones.set(id, true)
  const oldest = tombstones.size > TOMBSTONES_MAX ? tombstones.keys().next().value : undefined
  if (oldest !== undefined) {
    tombstones.delete(oldest)
  }
}

function tombstoned(key: string): boolean {
  const pairedHostId = pairedHostIdOf(key)
  const serverId = executionHostIdOf(key)
  return (
    pairedHostId !== undefined &&
    (tombstones.has(pairedTombstone(pairedHostId)) ||
      (serverId !== undefined && tombstones.has(serverTombstone(pairedHostId, serverId))))
  )
}

function fenceOf(key: string): Fence {
  let fence = fences.get(key)
  if (!fence) {
    fence = { epoch: 0, acceptedSeq: 0 }
    fences.set(key, fence)
  }
  return fence
}

/** Hears each key whose bots were dropped: its entry, overlays and flights go with it. */
export function onHostBotsKeyDropped(listener: (key: string) => void): () => void {
  droppedListeners.add(listener)
  return () => droppedListeners.delete(listener)
}

function ownerOf(key: string, base: RpcClient): RpcClient {
  const pairedHostId = pairedHostIdOf(key)
  return (pairedHostId !== undefined ? owners.get(pairedHostId) : undefined) ?? base
}

/** Captures the lifetime a read of `key` through `client` starts in; registers the key's fence. */
export function captureHostBotsLifetime(key: string, client: RpcClient): HostBotsLifetime {
  const base = baseRpcClientOf(client)
  const owner = ownerOf(key, base)
  return {
    key,
    pairedHostId: pairedHostIdOf(key),
    fenceEpoch: fenceOf(key).epoch,
    owner,
    connection: hostConnectionEpoch(owner)
  }
}

/** Whether a read that started in `life`, through `client`, may still send or publish. */
export function isHostBotsLifetimeCurrent(life: HostBotsLifetime, client: RpcClient): boolean {
  const base = baseRpcClientOf(client)
  return (
    fences.get(life.key)?.epoch === life.fenceEpoch &&
    !tombstoned(life.key) &&
    ownerOf(life.key, base) === life.owner &&
    (client === life.owner || base === life.owner) &&
    hostConnectionEpoch(life.owner) === life.connection
  )
}

export function sameHostBotsLifetime(a: HostBotsLifetime, b: HostBotsLifetime): boolean {
  return (
    a.key === b.key &&
    a.fenceEpoch === b.fenceEpoch &&
    a.owner === b.owner &&
    a.connection === b.connection
  )
}

/** The next list send's place in order, minted once per call actually sent. */
export function mintHostBotsReadSeq(): number {
  readSeq += 1
  return readSeq
}

/** The newest seq minted so far: a reply acked now is newer than every list sent before it. */
export function readHostBotsReadSeq(): number {
  return readSeq
}

/** Whether an answer of `life`'s read sent as `seq` may publish now; if so, it is the newest accepted. */
export function acceptHostBotsAnswer(
  life: HostBotsLifetime,
  client: RpcClient,
  seq: number
): boolean {
  const fence = fences.get(life.key)
  if (!fence || !isHostBotsLifetimeCurrent(life, client) || seq < fence.acceptedSeq) {
    return false
  }
  fence.acceptedSeq = seq
  return true
}

function drop(key: string): void {
  const fence = fenceOf(key)
  fence.epoch += 1
  fence.acceptedSeq = 0
  droppedListeners.forEach((listener) => listener(key))
}

function keysOfPairedHost(pairedHostId: string): string[] {
  return [...fences.keys()].filter((key) => pairedHostIdOf(key) === pairedHostId)
}

/** The connection owner made (or replaced) the paired host's client: reads of any other one end. */
export function registerHostBotsClient(pairedHostId: string, client: RpcClient): void {
  tombstones.delete(pairedTombstone(pairedHostId))
  if (owners.get(pairedHostId) === client) {
    return
  }
  const replaced = owners.has(pairedHostId)
  owners.set(pairedHostId, client)
  if (replaced) {
    invalidateRelayInventories(pairedHostId)
    keysOfPairedHost(pairedHostId).forEach(drop)
  }
}

/** The connection owner forgot the paired host's client: every read through it ends. */
export function releaseHostBotsClient(pairedHostId: string): void {
  if (owners.delete(pairedHostId)) {
    invalidateRelayInventories(pairedHostId)
    keysOfPairedHost(pairedHostId).forEach(drop)
  }
}

/** One execution host's bots are gone: its entry, overlays and reads in flight. */
export function removeHostBots(key: string): void {
  drop(key)
  const pairedHostId = pairedHostIdOf(key)
  const serverId = executionHostIdOf(key)
  if (pairedHostId !== undefined && serverId !== undefined && !isOwnKey(key)) {
    tombstone(serverTombstone(pairedHostId, serverId))
  }
}

/** The paired host was removed: every key of it, registered or published, and a tombstone for late reads. */
export function removePairedHostBots(pairedHostId: string): void {
  tombstone(pairedTombstone(pairedHostId))
  owners.delete(pairedHostId)
  invalidateRelayInventories(pairedHostId)
  keysOfPairedHost(pairedHostId).forEach(drop)
}

function isOwnKey(key: string): boolean {
  return executionHostIdOf(key) === LOCAL_EXECUTION_HOST_ID
}

/** The paired host no longer relays servers: every server key of it goes, its own stays. */
export function removeRelayedHostBots(pairedHostId: string): void {
  keysOfPairedHost(pairedHostId)
    .filter((key) => !isOwnKey(key))
    .forEach(removeHostBots)
}

/** The relayed servers the paired host's keys name, its own excluded. */
export function relayedHostBotsKeys(pairedHostId: string): string[] {
  return keysOfPairedHost(pairedHostId).filter((key) => !isOwnKey(key))
}

/** An applied inventory lists the server ready again: its reads may publish. */
export function reviveRelayedHostBots(pairedHostId: string, serverId: string): void {
  tombstones.delete(serverTombstone(pairedHostId, serverId))
}

/** Per paired host, the newest relay inventory read started and the newest one applied. */
const inventories = new Map<string, { minted: number; applied: number }>()

/** A read of the paired host's relay inventory starts: its place among that host's inventory reads. */
export function mintRelayInventorySeq(pairedHostId: string): number {
  const entry = inventories.get(pairedHostId) ?? { minted: 0, applied: 0 }
  entry.minted += 1
  inventories.set(pairedHostId, entry)
  return entry.minted
}

/** Every inventory read of the paired host started so far is spent: its connection was removed or replaced. Seqs
 *  keep counting up, so one never comes round again for a read from before. */
function invalidateRelayInventories(pairedHostId: string): void {
  const entry = inventories.get(pairedHostId)
  if (entry) {
    entry.applied = entry.minted
  }
}

/** Whether an inventory read may change which servers the phone keeps: no newer one was applied. */
export function applyRelayInventory(pairedHostId: string, seq: number): boolean {
  const entry = inventories.get(pairedHostId)
  if (!entry || seq <= entry.applied) {
    return false
  }
  entry.applied = seq
  return true
}

/** An applied inventory: every server key it no longer lists goes, each ready one may publish again. */
export function takeRelayInventory(
  pairedHostId: string,
  servers: readonly { hostId: string; ready: boolean }[]
): void {
  const listed = new Set(servers.map((server) => server.hostId))
  for (const key of relayedHostBotsKeys(pairedHostId)) {
    const serverId = executionHostIdOf(key)
    if (serverId !== undefined && !listed.has(serverId)) {
      removeHostBots(key)
    }
  }
  for (const server of servers) {
    if (server.ready) {
      reviveRelayedHostBots(pairedHostId, server.hostId)
    }
  }
}

export function resetHostBotsLifetimeForTest(): void {
  inventories.clear()
  fences.clear()
  owners.clear()
  tombstones.clear()
  readSeq = 0
}
