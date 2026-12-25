import { useCallback, useSyncExternalStore } from 'react'
import {
  orcadUpdateAnywayConfirmation,
  orcadUpdateConsent,
  type OrcadManagedPastLiveTerminals
} from '../../../../../src/shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { hasReachedAppVersion } from '../../../../../src/shared/app-lifecycle/identity/app-version'
import { errorMessage } from '../../../../../src/shared/errors/error-message'
import {
  managedServerStatusRead,
  managedServerUpdate,
  type ManagedServerUpdateStatus
} from './host-managed-server-operations'
import { createKeyedUpdateListeners } from './keyed-update-listeners'

/** One SSH-managed server's update, as the phone follows it through the computer that runs it. */
export type ManagedServerUpdate = {
  status: ManagedServerUpdateStatus | null
  run:
    | { phase: 'idle' }
    | { phase: 'updating' }
    | { phase: 'updated'; forwardingRepairPending?: string }
    /** Update anyway confirms the same restart conditions as on the desktop. */
    | { phase: 'confirm'; pastLiveTerminals: OrcadManagedPastLiveTerminals }
    | { phase: 'failed'; reason: string }
}

// The desktop uploads and activates a new build over SSH, which can take minutes on a slow link.
const UPDATE_TIMEOUT_MS = 15 * 60_000
const STATUS_TIMEOUT_MS = 30_000
const IDLE: ManagedServerUpdate = { status: null, run: { phase: 'idle' } }

/** Identity only: compared by reference, never read. */
type ManagedServerOwner = Record<string, never>

// Keyed by the computer's store key for each server; pruned with the computer's server list.
const servers = new Map<string, ManagedServerUpdate>()
// One token per server in use; a reply for a forgotten server holds an old one and writes nothing.
const owners = new Map<string, ManagedServerOwner>()
const listeners = createKeyedUpdateListeners()

function ownerOf(key: string): ManagedServerOwner {
  let owner = owners.get(key)
  if (!owner) {
    owner = {}
    owners.set(key, owner)
  }
  return owner
}

function write(
  key: string,
  owner: ManagedServerOwner,
  next: (update: ManagedServerUpdate) => ManagedServerUpdate
): void {
  if (owners.get(key) !== owner) {
    return
  }
  const current = servers.get(key) ?? IDLE
  const updated = next(current)
  if (updated !== current) {
    servers.set(key, updated)
    listeners.notify([key])
  }
}

const read = (key: string): ManagedServerUpdate => servers.get(key) ?? IDLE

function sameStatus(a: ManagedServerUpdateStatus | null, b: ManagedServerUpdateStatus): boolean {
  return (
    a !== null &&
    a.activeVersion === b.activeVersion &&
    a.activeAppVersion === b.activeAppVersion &&
    a.availableUpdate === b.availableUpdate &&
    a.held === b.held
  )
}

/** Reads the server's version and whether the computer would update it; true once it answered. */
export function readManagedServerUpdate(
  desktopClient: RpcClient,
  key: string,
  environmentId: string
): Promise<boolean> {
  return readStatus(desktopClient, key, environmentId, ownerOf(key))
}

async function readStatus(
  desktopClient: RpcClient,
  key: string,
  environmentId: string,
  owner: ManagedServerOwner
): Promise<boolean> {
  try {
    const status = managedServerStatusRead.interpret(
      await managedServerStatusRead.request(
        desktopClient,
        // The row needs versions only; counting the server's terminals would cost it a connection.
        { selector: environmentId, skipTerminalCensus: true },
        { timeoutMs: STATUS_TIMEOUT_MS }
      )
    )
    write(key, owner, (update) =>
      sameStatus(update.status, status) ? update : { ...update, status }
    )
    return true
  } catch {
    return false
  }
}

/**
 * Asks the computer to update its server and waits for confirmation when required.
 * Resolves true when the computer refused the update.
 */
export async function runManagedServerUpdate(
  desktopClient: RpcClient,
  key: string,
  environmentId: string,
  /** Whether the computer's own list says its SSH to the server is up, once the phone can ask it. */
  serverConnected: () => Promise<boolean>,
  pastLiveTerminals?: OrcadManagedPastLiveTerminals
): Promise<boolean> {
  if (read(key).run.phase === 'updating') {
    return false
  }
  const owner = ownerOf(key)
  const incumbentVersion = read(key).status?.activeVersion ?? null
  write(key, owner, (update) => ({ ...update, run: { phase: 'updating' } }))
  let lost: ManagedServerUpdate['run'] | null = null
  let refused = false
  try {
    const outcome = managedServerUpdate.interpret(
      await managedServerUpdate.request(
        desktopClient,
        { selector: environmentId, ...(pastLiveTerminals ? { pastLiveTerminals } : {}) },
        { timeoutMs: UPDATE_TIMEOUT_MS }
      )
    )
    if (outcome.outcome !== 'deferred') {
      // The reply names the build the server now runs, so "Updated to" never waits on the read below.
      const { activeVersion, forwardingRepairPending } = outcome
      write(key, owner, (update) => ({
        ...update,
        status: update.status && {
          ...update.status,
          activeVersion,
          availableUpdate:
            update.status.availableUpdate === activeVersion ? null : update.status.availableUpdate
        },
        run: { phase: 'updated', forwardingRepairPending }
      }))
    } else {
      const confirmation = pastLiveTerminals ? null : orcadUpdateAnywayConfirmation(outcome)
      refused = confirmation === null
      write(key, owner, (update) => ({
        ...update,
        run: confirmation
          ? {
              phase: 'confirm',
              pastLiveTerminals: orcadUpdateConsent(incumbentVersion, confirmation)
            }
          : { phase: 'failed', reason: outcome.reason }
      }))
    }
  } catch (error) {
    // A lost reply proves nothing: the desktop may still have updated it, so the read below decides.
    lost = { phase: 'failed', reason: errorMessage(error) }
    const failed = lost
    write(key, owner, (update) => ({ ...update, run: failed }))
  }
  // A server forgotten meanwhile (its computer removed) is not asked again, nor kept. After a lost
  // reply the desktop's SSH may be down, and a read would make it dial; the next visit reads instead.
  if (owners.get(key) !== owner || (lost !== null && !(await serverConnected()))) {
    return refused
  }
  // The server may have moved on (or been moved on by another desktop): read what it runs now.
  await readStatus(desktopClient, key, environmentId, owner)
  // Only a lost reply's row, while still shown, and only once the server really runs another build:
  // a refused or held update also leaves no offer behind.
  write(key, owner, (update) =>
    lost !== null &&
    update.run === lost &&
    incumbentVersion !== null &&
    update.status?.activeVersion != null &&
    update.status.activeVersion !== incumbentVersion
      ? { ...update, run: { phase: 'updated' } }
      : update
  )
  return refused
}

/** Closes a confirm or a finished result; an update in flight keeps going. */
export function settleManagedServerUpdate(key: string): void {
  write(key, ownerOf(key), (update) =>
    update.run.phase === 'updating' || update.run.phase === 'idle'
      ? update
      : { ...update, run: { phase: 'idle' } }
  )
}

/** Forgets servers that are gone: all of a removed computer's (`evenIfRunning`, so its late reply
 *  writes nothing), or ones its list no longer has, which keep an update under way. */
export function forgetManagedServerUpdates(
  forget: (key: string) => boolean,
  options: { evenIfRunning?: boolean } = {}
): void {
  const removed: string[] = []
  for (const key of owners.keys()) {
    if (forget(key) && (options.evenIfRunning === true || read(key).run.phase !== 'updating')) {
      owners.delete(key)
      if (servers.delete(key)) {
        removed.push(key)
      }
    }
  }
  if (removed.length > 0) {
    listeners.notify(removed)
  }
}

export function useManagedServerUpdate(key: string): ManagedServerUpdate {
  const snapshot = (): ManagedServerUpdate => read(key)
  const subscribeToKey = useCallback(
    (listener: () => void) => listeners.subscribeKey(key, listener),
    [key]
  )
  return useSyncExternalStore(subscribeToKey, snapshot, snapshot)
}

export function managedServerUpdateDue(update: ManagedServerUpdate): boolean {
  return (
    update.run.phase !== 'idle' ||
    (Boolean(update.status?.availableUpdate) && update.status?.held !== true)
  )
}

/**
 * The computer has no newer build to deploy, yet offers itself an Orca the server is short of: the
 * server gets that version only once the computer updates. Read from the computer's own offer and
 * the server's last status, both on this screen.
 */
export function managedServerBehindComputer(
  update: ManagedServerUpdate,
  computerOffer: string | null
): boolean {
  const status = update.status
  return (
    computerOffer !== null &&
    status !== null &&
    !status.held &&
    status.availableUpdate === null &&
    status.activeAppVersion !== null &&
    !hasReachedAppVersion(status.activeAppVersion, computerOffer)
  )
}

/** The keys among these with something to show, joined by newlines: a string, so only a change in
 *  that set re-renders. */
export function useDueManagedServerUpdateKeys(
  keys: readonly string[],
  computerOffer: string | null
): string {
  const due = (): string =>
    keys
      .filter((key) => {
        const update = read(key)
        return managedServerUpdateDue(update) || managedServerBehindComputer(update, computerOffer)
      })
      .join('\n')
  return useSyncExternalStore(listeners.subscribe, due, due)
}
