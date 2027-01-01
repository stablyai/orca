import type {
  RemoteServerUpdateRestartImpact,
  RemoteServerUpdaterSnapshot
} from '../../../../../src/shared/remote-runtime/host-catalog/remote-server-update'
import {
  downloadRemoteServerUpdate,
  installRemoteServerUpdate,
  type RemoteServerUpdateStageTransport
} from '../../../../../src/shared/remote-runtime/host-updates/remote-server-update-stages'
import { pollRemoteServerUpdater } from '../../../../../src/shared/remote-runtime/host-updates/remote-server-updater-polling'
import type { RemoteServerUpdateEntry } from '../../../../../src/shared/remote-runtime/host-updates/remote-server-update-entry'
import type { HostClientAcquisition } from '../../../transport/connection/host-client-acquisition-registry'
import type { RpcClientContextValue } from '../../../transport/connection/rpc-client-context-contract'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  newestImpactRead,
  readHostOrcaRestartImpact,
  restartImpactShown,
  startImpactRead
} from './host-orca-restart-impact'
import { claimSnapshotRead, snapshotChange, startSnapshotRead } from './host-orca-update-snapshot'
import { runHostOrcaUpdateRecheck } from './host-orca-update-recheck'
import {
  connectedClient,
  hostOrcaUpdateKeyOwnedBy,
  hostOrcaUpdateTarget,
  readSnapshot,
  stageTransport,
  STATUS_READ_TIMEOUT_MS
} from './host-orca-update-transport'
import { createKeyedUpdateListeners } from './keyed-update-listeners'
import { PHONE_UPDATE_TIMING, startEntry, withoutInstall } from './host-orca-update-entry'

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

const EMPTY: HostOrcaUpdate = { snapshot: null, entry: null, impact: null, busy: false }

const hosts = new Map<string, HostOrcaUpdate>()
const listeners = createKeyedUpdateListeners()
// One token per computer in use; work for a removed computer holds an old token and writes nothing.
/** Identity only: compared by reference, never read. */
type HostOrcaUpdateOwner = Record<string, never>
const owners = new Map<string, HostOrcaUpdateOwner>()
function showSnapshot(
  hostId: string,
  owner: HostOrcaUpdateOwner,
  readNumber: number,
  snapshot: RemoteServerUpdaterSnapshot
): void {
  if (!claimSnapshotRead(owner, readNumber)) {
    return
  }
  // Reopening Edit computer on an unchanged computer publishes nothing.
  const change = snapshotChange(read(hostId).snapshot, snapshot)
  if (change) {
    write(hostId, (update) => ({ ...update, snapshot }), owner, change === 'steps')
  }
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
  owner: HostOrcaUpdateOwner = ownerOf(hostId),
  keyOnly = false
): void {
  if (owners.get(hostId) !== owner) {
    return
  }
  const current = hosts.get(hostId) ?? EMPTY
  const updated = next(current)
  if (updated !== current) {
    hosts.set(hostId, updated)
    listeners.notify([hostId], keyOnly)
  }
}

const read = (hostId: string): HostOrcaUpdate => hosts.get(hostId) ?? EMPTY

/** Reads where the computer's updater stands, as Edit computer opens; never starts a check there.
 *  True once it answered. */
export async function readHostOrcaUpdate(client: RpcClient, hostId: string): Promise<boolean> {
  const owner = ownerOf(hostId)
  const readNumber = startSnapshotRead(owner)
  try {
    showSnapshot(hostId, owner, readNumber, await readSnapshot(client, STATUS_READ_TIMEOUT_MS))
    return true
  } catch {
    // An older host or a dropped read keeps the last answer; the row then shows the version alone.
    return false
  }
}

/** Asks a server with no window to look for an update, as Edit computer opens: up to 1.4.328 nothing
 *  else does. A desktop checks by itself, and a check there would also show on its screen. */
export async function checkHostOrcaUpdate(
  connections: RpcClientContextValue,
  hostId: string
): Promise<void> {
  const { snapshot, entry, busy } = read(hostId)
  const status = snapshot?.status
  // A failed check is worth repeating; a failed download or install is a result to keep.
  const checkable =
    status?.state === 'idle' ||
    status?.state === 'not-available' ||
    (status?.state === 'error' && !status.failurePhase)
  if (
    busy ||
    entry ||
    !snapshot?.support.automatic ||
    snapshot.support.installMode !== 'supervised-headless-serve' ||
    !checkable
  ) {
    return
  }
  const owner = ownerOf(hostId)
  const transport = stageTransport(connections, hostId, () => owners.get(hostId) === owner)
  try {
    const first = await transport.check(hostId, {})
    const checked =
      first.status.state === 'checking'
        ? await pollRemoteServerUpdater(
            hostId,
            transport,
            PHONE_UPDATE_TIMING,
            (next) => next.status.state !== 'checking',
            () => {}
          )
        : first
    // Numbered now, not when asked: a visit in between may have read "checking" and must not outrank the answer.
    showSnapshot(hostId, owner, startSnapshotRead(owner), checked)
  } catch {
    // Nobody asked for this check, so a failed one shows nothing.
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
  // A server's calls ride the computer's connection, so that is the one held open.
  const connectionHostId = hostOrcaUpdateTarget(hostId).hostId
  connections.acquire(connectionHostId, holder)
  write(hostId, (update) => ({ ...update, busy: true }), owner)
  try {
    return await stage(stageTransport(connections, hostId, () => owners.get(hostId) === owner))
  } finally {
    connections.release(connectionHostId, holder)
    write(hostId, (update) => ({ ...update, busy: false }), owner)
  }
}

const onProgress =
  (hostId: string, owner: HostOrcaUpdateOwner) => (entry: RemoteServerUpdateEntry) =>
    write(hostId, (update) => ({ ...update, entry }), owner)

/** Downloads the offered update, or follows one already downloading; with `recheck`, checks the current runtime fresh. */
export async function downloadHostOrcaUpdate(
  connections: RpcClientContextValue,
  hostId: string,
  name: string,
  options?: { recheck?: true }
): Promise<void> {
  const owner = ownerOf(hostId)
  const state = read(hostId)
  if (!state.snapshot && !(options?.recheck && state.entry)) {
    return
  }
  const downloaded = await runStage(connections, hostId, async (transport) => {
    const readNumber = startSnapshotRead(owner)
    const onSnapshot = (s: RemoteServerUpdaterSnapshot) =>
      showSnapshot(hostId, owner, readNumber, s)
    if (options?.recheck) {
      return runHostOrcaUpdateRecheck(hostId, name, state, transport, {
        onProgress: onProgress(hostId, owner),
        onSnapshot,
        onAvailable: () => write(hostId, (u) => ({ ...u, entry: null, impact: null }), owner)
      })
    }
    let fresh: RemoteServerUpdaterSnapshot | undefined
    try {
      onSnapshot((fresh = await transport.getUpdaterStatus(hostId, STATUS_READ_TIMEOUT_MS)))
    } catch {
      // The stage itself reports a computer it can't reach.
    }
    const start =
      state.entry?.phase === 'failed'
        ? { ...withoutInstall(state.entry), name }
        : startEntry(hostId, name, state.snapshot!)
    const skipRelayed =
      hostOrcaUpdateTarget(hostId).server !== null && fresh?.status.state === 'available'
    return downloadRemoteServerUpdate(start, transport, onProgress(hostId, owner), {
      ...(fresh ? (skipRelayed ? { checkedStatus: fresh } : { from: fresh }) : {}),
      timing: PHONE_UPDATE_TIMING
    })
  })
  if (!options?.recheck && downloaded?.phase === 'current') {
    showVerifiedVersion(connections, hostId, owner, downloaded)
  }
  if (downloaded?.phase === 'downloaded') {
    write(hostId, (update) => ({ ...update, entry: downloaded }), owner)
    await refreshHostOrcaRestartImpact(connections, hostId, owner)
  }
}

export const recheckHostOrcaUpdate = (
  connections: RpcClientContextValue,
  hostId: string,
  name: string
): Promise<void> => downloadHostOrcaUpdate(connections, hostId, name, { recheck: true })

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
  const readNumber = startImpactRead(owner)
  // Restart stays off until this read lands, so it never confirms against an older list.
  write(hostId, (update) => ({ ...update, impact: { state: 'loading' } }), owner)
  showImpact(hostId, owner, readNumber, await readHostOrcaRestartImpact(connections, hostId))
}

/** Only the newest read decides; an older one landing late never puts its list back on the confirm. */
function showImpact(
  hostId: string,
  owner: HostOrcaUpdateOwner,
  readNumber: number,
  impact: HostOrcaRestartImpact
): void {
  write(
    hostId,
    (update) => (newestImpactRead(owner, readNumber) ? { ...update, impact } : update),
    owner
  )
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
  // The list the user accepted with this tap; a sheet reopened meanwhile may refresh the shown one.
  const accepted = read(hostId).impact
  const updated = await runStage(connections, hostId, async (transport) => {
    if (!entry.install) {
      // Anything that would now stop and wasn't on the confirm is shown first, never restarted over.
      const readNumber = startImpactRead(owner)
      const now = await readHostOrcaRestartImpact(connections, hostId)
      showImpact(hostId, owner, readNumber, now)
      if (!restartImpactShown(accepted, now)) {
        return entry
      }
    }
    return installRemoteServerUpdate(entry, transport, onProgress(hostId, owner), {
      timing: PHONE_UPDATE_TIMING,
      // A restart already asked for is waited for again, never asked for twice.
      ...(entry.install ? { install: entry.install } : {})
    })
  })
  if (updated?.phase === 'updated') {
    showVerifiedVersion(connections, hostId, owner, updated)
  } else if (updated?.error === 'remote_update_runtime_changed') {
    refreshSnapshotQuietly(connections, hostId)
  }
}

function refreshSnapshotQuietly(connections: RpcClientContextValue, hostId: string): void {
  try {
    void readHostOrcaUpdate(connectedClient(connections, hostId), hostId)
  } catch {
    // Not connected: the next visit reads it.
  }
}

/**
 * The version a stage just verified, shown as a status read taken now: it stands even if the read
 * after it fails (the old offer went with the old process), and any read started later replaces it.
 */
function showVerifiedVersion(
  connections: RpcClientContextValue,
  hostId: string,
  owner: HostOrcaUpdateOwner,
  verified: RemoteServerUpdateEntry
): void {
  const readNumber = startSnapshotRead(owner)
  const before = read(hostId).snapshot
  if (before && verified.currentVersion) {
    showSnapshot(hostId, owner, readNumber, {
      ...before,
      appVersion: verified.currentVersion,
      runtimeId: verified.runtimeId ?? before.runtimeId,
      status: { state: 'idle' }
    })
  }
  refreshSnapshotQuietly(connections, hostId)
}

/** Forgets a removed computer, with every server update followed through it; one under way ends. */
export function forgetHostOrcaUpdate(hostId: string): void {
  forgetHostOrcaUpdates((key) => hostOrcaUpdateKeyOwnedBy(key, hostId), { evenIfBusy: true })
}

/** Forgets followed updates that are gone; a server its list dropped keeps an update under way. */
export function forgetHostOrcaUpdates(
  forget: (key: string) => boolean,
  options: { evenIfBusy?: boolean } = {}
): void {
  const removed: string[] = []
  for (const key of owners.keys()) {
    if (forget(key) && (options.evenIfBusy === true || !read(key).busy)) {
      owners.delete(key)
      if (hosts.delete(key)) {
        removed.push(key)
      }
    }
  }
  if (removed.length > 0) {
    listeners.notify(removed)
  }
}

/** Forgets a finished update once its sheet closes (by this phone, or found current); a running one
 *  keeps going. The version it reached was shown when verified, so the status the row shows stays. */
export function settleHostOrcaUpdate(hostId: string): void {
  const { busy, entry } = read(hostId)
  if (busy || !entry || (entry.phase !== 'updated' && entry.phase !== 'current')) {
    return
  }
  write(hostId, (update) => ({ ...update, entry: null, impact: null }))
}

/** Drops a failed update whose version the computer has since reached, so a newer offer starts fresh. */
export function discardHostOrcaUpdate(hostId: string): void {
  write(hostId, (update) =>
    update.busy || update.entry?.phase !== 'failed'
      ? update
      : { ...update, entry: null, impact: null }
  )
}

/** For the hooks in use-host-orca-update: notified on every change to any followed update. */
export const subscribeHostOrcaUpdates = listeners.subscribe

/** For the hooks in use-host-orca-update: notified only when this key's update changes. */
export const subscribeHostOrcaUpdate = listeners.subscribeKey

/** One followed update by key, as last written. */
export function readHostOrcaUpdateState(key: string): HostOrcaUpdate {
  return read(key)
}

/** What opening an update sheet starts: a fresh restart list, or following an update the computer already has under way. */
export function prepareHostOrcaUpdateSheet(
  connections: RpcClientContextValue,
  key: string,
  name: string
): void {
  const { entry, snapshot } = read(key)
  // The confirm names what's running now, not when the download finished.
  if (entry?.phase === 'downloaded') {
    void refreshHostOrcaRestartImpact(connections, key)
  } else if (
    !entry &&
    (snapshot?.status.state === 'downloaded' || snapshot?.status.state === 'downloading')
  ) {
    void downloadHostOrcaUpdate(connections, key, name)
  }
}
