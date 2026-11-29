import { useSyncExternalStore } from 'react'
import type {
  RemoteServerUpdateRestartImpact,
  RemoteServerUpdaterSnapshot
} from '../../../../../src/shared/remote-runtime/host-catalog/remote-server-update'
import {
  downloadRemoteServerUpdate,
  installRemoteServerUpdate,
  type RemoteServerUpdateStageTransport
} from '../../../../../src/shared/remote-runtime/host-updates/remote-server-update-stages'
import type {
  RemoteServerUpdateEntry,
  RemoteServerUpdateTiming
} from '../../../../../src/shared/remote-runtime/host-updates/remote-server-update-entry'
import type { HostClientAcquisition } from '../../../transport/connection/host-client-acquisition-registry'
import type { RpcClientContextValue } from '../../../transport/connection/rpc-client-context-contract'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { updaterRestartImpactRead } from './host-orca-update-operations'
import { offeredOrcaVersion, sameSnapshot } from './host-orca-update-snapshot'
import {
  connectedClient,
  readSnapshot,
  stageTransport,
  STATUS_READ_TIMEOUT_MS
} from './host-orca-update-transport'

export type HostOrcaRestartImpact =
  | { state: 'loading' }
  | { state: 'ready'; impact: RemoteServerUpdateRestartImpact }
  // The host didn't say; the confirm must not read as "nothing stops".
  | { state: 'unknown' }

/** One computer's Orca update as the phone follows it; kept while the app runs, so Hide never stops it. */
export type HostOrcaUpdate = {
  /** The computer's updater as last read. */
  snapshot: RemoteServerUpdaterSnapshot | null
  /** The update the phone is running or ran, from Download to back online. */
  entry: RemoteServerUpdateEntry | null
  impact: HostOrcaRestartImpact | null
  /** A stage is in flight; a second tap does nothing. */
  busy: boolean
}

// A phone polls gently: once a second is enough to move a progress bar and see the restart.
const PHONE_UPDATE_TIMING: RemoteServerUpdateTiming = {
  operationTimeoutMs: 10 * 60 * 1000,
  reconnectTimeoutMs: 3 * 60 * 1000,
  pollIntervalMs: 1000
}
const EMPTY: HostOrcaUpdate = { snapshot: null, entry: null, impact: null, busy: false }

const hosts = new Map<string, HostOrcaUpdate>()
const listeners = new Set<() => void>()
// One token per computer in use; work for a removed computer holds an old token and writes nothing.
/** Identity only: compared by reference, never read. */
type HostOrcaUpdateOwner = Record<string, never>
const owners = new Map<string, HostOrcaUpdateOwner>()
// Restart-impact reads per computer in use; goes with its owner.
const impactReads = new WeakMap<HostOrcaUpdateOwner, number>()
// Updater status reads per computer in use: the newest one started so far, and the newest shown.
const snapshotReads = new WeakMap<HostOrcaUpdateOwner, { started: number; shown: number }>()

/** Numbers a status read, so a slower older one can't replace what a newer one already showed. */
function startSnapshotRead(owner: HostOrcaUpdateOwner): number {
  const reads = snapshotReads.get(owner) ?? { started: 0, shown: 0 }
  reads.started += 1
  snapshotReads.set(owner, reads)
  return reads.started
}

function showSnapshot(
  hostId: string,
  owner: HostOrcaUpdateOwner,
  readNumber: number,
  snapshot: RemoteServerUpdaterSnapshot
): void {
  const reads = snapshotReads.get(owner)
  if (!reads || readNumber <= reads.shown) {
    return
  }
  reads.shown = readNumber
  // Reopening Edit computer on an unchanged computer publishes nothing.
  write(
    hostId,
    (update) => (sameSnapshot(update.snapshot, snapshot) ? update : { ...update, snapshot }),
    owner
  )
}

function ownerOf(hostId: string): HostOrcaUpdateOwner {
  let owner = owners.get(hostId)
  if (!owner) {
    owner = {}
    owners.set(hostId, owner)
  }
  return owner
}

function write(
  hostId: string,
  next: (update: HostOrcaUpdate) => HostOrcaUpdate,
  owner: HostOrcaUpdateOwner = ownerOf(hostId)
): void {
  if (owners.get(hostId) !== owner) {
    return
  }
  const current = hosts.get(hostId) ?? EMPTY
  const updated = next(current)
  if (updated !== current) {
    hosts.set(hostId, updated)
    listeners.forEach((listener) => listener())
  }
}

const read = (hostId: string): HostOrcaUpdate => hosts.get(hostId) ?? EMPTY

/** Reads where the computer's updater stands, as Edit computer opens; never starts a check there. */
export async function readHostOrcaUpdate(client: RpcClient, hostId: string): Promise<void> {
  const owner = ownerOf(hostId)
  const readNumber = startSnapshotRead(owner)
  try {
    showSnapshot(hostId, owner, readNumber, await readSnapshot(client, STATUS_READ_TIMEOUT_MS))
  } catch {
    // An older host or a dropped read keeps the last answer; the row then shows the version alone.
  }
}

function startEntry(
  hostId: string,
  name: string,
  snapshot: RemoteServerUpdaterSnapshot
): RemoteServerUpdateEntry {
  return {
    environmentId: hostId,
    name,
    phase: 'available',
    currentVersion: snapshot.appVersion,
    targetVersion: offeredOrcaVersion(snapshot),
    progress: null,
    runtimeId: snapshot.runtimeId,
    liveTabCount: 0,
    liveLeafCount: 0,
    support: snapshot.support,
    error: null
  }
}

/** Holds the computer's connection while a stage runs, so leaving Edit computer never drops the update. */
async function runStage(
  connections: RpcClientContextValue,
  hostId: string,
  stage: (transport: RemoteServerUpdateStageTransport) => Promise<RemoteServerUpdateEntry>
): Promise<RemoteServerUpdateEntry | null> {
  if (read(hostId).busy) {
    return null
  }
  const owner = ownerOf(hostId)
  const holder: HostClientAcquisition = {}
  connections.acquire(hostId, holder)
  write(hostId, (update) => ({ ...update, busy: true }), owner)
  try {
    return await stage(stageTransport(connections, hostId, () => owners.get(hostId) === owner))
  } finally {
    connections.release(hostId, holder)
    write(hostId, (update) => ({ ...update, busy: false }), owner)
  }
}

// A fresh try asks for its own restart; only "Check again" reuses the one already accepted.
function withoutInstall(entry: RemoteServerUpdateEntry): RemoteServerUpdateEntry {
  const { install: _accepted, ...rest } = entry
  return rest
}

const onProgress =
  (hostId: string, owner: HostOrcaUpdateOwner) => (entry: RemoteServerUpdateEntry) =>
    write(hostId, (update) => ({ ...update, entry }), owner)

/** Downloads the offered update, or follows one already downloading; then reads what a restart stops. */
export async function downloadHostOrcaUpdate(
  connections: RpcClientContextValue,
  hostId: string,
  name: string
): Promise<void> {
  const owner = ownerOf(hostId)
  const { entry, snapshot: known } = read(hostId)
  if (!known) {
    return
  }
  const downloaded = await runStage(connections, hostId, async (transport) => {
    // Another client may have started or finished the download since the screen read it.
    let snapshot = known
    const readNumber = startSnapshotRead(owner)
    try {
      snapshot = await transport.getUpdaterStatus(hostId, STATUS_READ_TIMEOUT_MS)
      showSnapshot(hostId, owner, readNumber, snapshot)
    } catch {
      // The stage itself reports a computer it can't reach.
    }
    const start =
      entry?.phase === 'failed'
        ? { ...withoutInstall(entry), name }
        : startEntry(hostId, name, snapshot)
    return downloadRemoteServerUpdate(start, transport, onProgress(hostId, owner), {
      // A state the coordinator can't resume from (idle, error) checks again first.
      from: snapshot,
      timing: PHONE_UPDATE_TIMING
    })
  })
  if (downloaded?.phase !== 'downloaded') {
    return
  }
  write(hostId, (update) => ({ ...update, entry: downloaded }), owner)
  await refreshHostOrcaRestartImpact(connections, hostId, owner)
}

/** Reads again what a restart would stop, right before the confirm is shown. */
export async function refreshHostOrcaRestartImpact(
  connections: RpcClientContextValue,
  hostId: string,
  owner: HostOrcaUpdateOwner = ownerOf(hostId)
): Promise<void> {
  // A download that finished as its computer was removed brings nothing back into the store.
  if (owners.get(hostId) !== owner) {
    return
  }
  const readNumber = (impactReads.get(owner) ?? 0) + 1
  impactReads.set(owner, readNumber)
  // Only the newest read decides; an older one landing late never reopens the confirm on its list.
  const latest = (update: HostOrcaUpdate, next: HostOrcaRestartImpact): HostOrcaUpdate =>
    impactReads.get(owner) === readNumber ? { ...update, impact: next } : update
  // Restart stays off until this read lands, so it never confirms against an older list.
  write(hostId, (update) => ({ ...update, impact: { state: 'loading' } }), owner)
  try {
    const client = connectedClient(connections, hostId)
    const impact = updaterRestartImpactRead.interpret(
      await updaterRestartImpactRead.request(client, undefined, {
        timeoutMs: STATUS_READ_TIMEOUT_MS
      })
    )
    write(hostId, (update) => latest(update, { state: 'ready', impact }), owner)
  } catch {
    write(hostId, (update) => latest(update, { state: 'unknown' }), owner)
  }
}

/** Restarts the computer onto its downloaded update, only after the confirm; or waits again for one. */
export async function restartHostOrcaUpdate(
  connections: RpcClientContextValue,
  hostId: string
): Promise<void> {
  const owner = ownerOf(hostId)
  const { entry } = read(hostId)
  if (!entry || (entry.phase !== 'downloaded' && !entry.install)) {
    return
  }
  const updated = await runStage(connections, hostId, (transport) =>
    installRemoteServerUpdate(entry, transport, onProgress(hostId, owner), {
      timing: PHONE_UPDATE_TIMING,
      // A restart already asked for is waited for again, never asked for twice.
      ...(entry.install ? { install: entry.install } : {})
    })
  )
  if (updated?.phase === 'updated') {
    // The verified version stands even if the read below fails: the old offer is gone with the old
    // process, and only a fresh status may offer a newer one.
    const verified = startSnapshotRead(owner)
    const before = read(hostId).snapshot
    if (before && updated.currentVersion) {
      showSnapshot(hostId, owner, verified, {
        ...before,
        appVersion: updated.currentVersion,
        runtimeId: updated.runtimeId ?? before.runtimeId,
        status: { state: 'idle' }
      })
    }
    const client = connections.getAllClients().find((item) => item.hostId === hostId)?.client
    if (client) {
      void readHostOrcaUpdate(client, hostId)
    }
  }
}

/** Forgets a removed computer. */
export function forgetHostOrcaUpdate(hostId: string): void {
  owners.delete(hostId)
  if (hosts.delete(hostId)) {
    listeners.forEach((listener) => listener())
  }
}

/** Forgets a finished update once its sheet closes (by this phone, or found current); a running one keeps going. */
export function settleHostOrcaUpdate(hostId: string): void {
  const { busy, entry, snapshot } = read(hostId)
  if (busy || !entry || (entry.phase !== 'updated' && entry.phase !== 'current')) {
    return
  }
  const owner = ownerOf(hostId)
  // The version the stage verified outlives the entry, until a fresh status read replaces it.
  if (snapshot && entry.currentVersion && entry.currentVersion !== snapshot.appVersion) {
    showSnapshot(hostId, owner, startSnapshotRead(owner), {
      ...snapshot,
      appVersion: entry.currentVersion,
      runtimeId: entry.runtimeId ?? snapshot.runtimeId,
      status: { state: 'idle' }
    })
  }
  write(hostId, (update) => ({ ...update, entry: null, impact: null }), owner)
}

/** Drops a failed update whose version the computer has since reached, so a newer offer starts fresh. */
export function discardHostOrcaUpdate(hostId: string): void {
  write(hostId, (update) =>
    update.busy || update.entry?.phase !== 'failed'
      ? update
      : { ...update, entry: null, impact: null }
  )
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The version a restart the phone asked for is heading to, while the computer is away. */
export function useHostOrcaRestartingTo(hostId: string): string | null {
  const restartingTo = (): string | null => {
    const entry = read(hostId).entry
    return entry?.phase === 'restarting' ? entry.targetVersion : null
  }
  return useSyncExternalStore(subscribe, restartingTo, restartingTo)
}

export function useHostOrcaUpdate(hostId: string): HostOrcaUpdate {
  const snapshot = (): HostOrcaUpdate => read(hostId)
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
