import type { PortForwardEntry, SavedPortForward } from '#shared/remote-runtime/ssh/ssh-types'
import { sshLoopbackPortForwardHost } from '#shared/workspace/ports/port-forward-loopback-host'
import { savedForwardLocalPorts } from '../../ports/paired-forwards/paired-port-forward-saved'
import {
  connectionManager,
  portForwardManager
} from '../../ssh/application/ssh-application-context'
import { broadcastPortForwards } from '../../ssh/application/ssh-renderer-broadcast'
import type { SshConnection } from '../../ssh/connection/ssh-connection'
import { addForwardOnFreeLocalPort } from '../../ssh/port-forwarding/forward-local-port-choice'
import { serializePortForwardChange } from '../../ssh/port-forwarding/ssh-managed-port-forward-restore'
import { PortForwardTornDownError } from '../../ssh/port-forwarding/ssh-port-forward'
import { persistPortForwards } from '../../ssh/port-forwarding/ssh-port-forward-persistence'
import { clearForwardFailure } from '../../ssh/port-forwarding/ssh-port-forward-unrestored'
import { getSshTargetRegistryStore } from '../../ssh/targets/ssh-target-registry'

// Covers a fresh OpenSSH login through a jump host; past it the click reports a failure.
const FORWARD_LISTENER_TIMEOUT_MS = 20_000

type EnsurePortForwardArgs = { targetId: string; remotePort: number; remoteHost?: string }

/** A loopback port on the host that the user wants to open here. */
type WantedForward = { targetId: string; remoteHost: string; remotePort: number }

function parseWantedForward(args: EnsurePortForwardArgs): WantedForward {
  const targetId = typeof args?.targetId === 'string' ? args.targetId : ''
  const remotePort = args?.remotePort
  const remoteHost =
    args?.remoteHost === undefined
      ? 'localhost'
      : typeof args.remoteHost === 'string'
        ? sshLoopbackPortForwardHost(args.remoteHost)
        : null
  if (
    !targetId ||
    !remoteHost ||
    !Number.isInteger(remotePort) ||
    remotePort < 1 ||
    remotePort > 65_535
  ) {
    throw new Error('Invalid port forward request')
  }
  return { targetId, remoteHost, remotePort }
}

function reaches(forward: SavedPortForward, wanted: WantedForward): boolean {
  return (
    forward.remotePort === wanted.remotePort &&
    sshLoopbackPortForwardHost(forward.remoteHost) === wanted.remoteHost
  )
}

/** The saved forward to bring back: the one a stale forward was opened from, else any to the same port. */
function findSavedForward(
  wanted: WantedForward,
  closedStale: readonly PortForwardEntry[]
): SavedPortForward | undefined {
  const saved = getSshTargetRegistryStore()?.getTarget(wanted.targetId)?.portForwards ?? []
  const stale = closedStale.find((forward) => reaches(forward, wanted))
  return (
    (stale &&
      saved.find(
        (forward) =>
          forward.localPort === stale.localPort &&
          forward.remotePort === stale.remotePort &&
          forward.remoteHost === stale.remoteHost
      )) ??
    saved.find((forward) => reaches(forward, wanted))
  )
}

/** Saved forwards of every host, SSH or paired, keep their ports: one restoring as this starts would answer its probe. */
function localPortsToAvoid(saved: SavedPortForward | undefined): Set<number> {
  const ports = savedForwardLocalPorts()
  if (saved) {
    ports.delete(saved.localPort)
  }
  return ports
}

function startForward(
  { targetId, remoteHost, remotePort }: WantedForward,
  conn: SshConnection,
  saved: SavedPortForward | undefined,
  reservedLocalPorts: Set<number>
): Promise<PortForwardEntry> {
  return addForwardOnFreeLocalPort({
    remotePort,
    preferredLocalPort: saved && saved.localPort > 0 ? saved.localPort : undefined,
    add: (localPort) =>
      portForwardManager!.addForward(
        targetId,
        conn,
        localPort,
        remoteHost,
        remotePort,
        saved?.label
      ),
    remove: (id) => portForwardManager!.removeForwardAndWait(id),
    // SSH forwards listen on 127.0.0.1 only.
    holdsIpv6Loopback: false,
    // Persisting a new forward on a saved one's port would also drop that saved mapping.
    reservedLocalPorts,
    // The caller opens the address next; a slow SSH login must not hand it a port nothing answers yet.
    listening: {
      timeoutMs: FORWARD_LISTENER_TIMEOUT_MS,
      isOpen: async (started) =>
        connectionManager!.getConnection(targetId) === conn &&
        !conn.isDisposed() &&
        portForwardManager!.isForwardOpen(started.id, conn),
      // An ssh2 forward already listens; probing it would use up the remote's first connection.
      listensOnStart: (started) => portForwardManager!.forwardListensOnStart(started.id)
    }
  })
}

function wasReplaced(targetId: string, conn: SshConnection): boolean {
  return conn.isDisposed() || connectionManager!.getConnection(targetId) !== conn
}

/** Returns the forward that serves the wanted port, opening one only when none does. */
export function ensureSshPortForward(
  args: EnsurePortForwardArgs
): Promise<{ entry: PortForwardEntry; created: boolean }> {
  const wanted = parseWantedForward(args)
  const { targetId } = wanted
  return serializePortForwardChange(targetId, async () => {
    const conn = connectionManager!.getConnection(targetId)
    if (!conn || conn.isDisposed()) {
      throw new Error(`SSH connection "${targetId}" not found`)
    }
    // Replaced transports leave forwards holding local ports but reaching nothing.
    const closedStale = await portForwardManager!.closeStaleForwards(targetId, conn)
    const broadcastClosedStale = (): void => {
      if (closedStale.length > 0) {
        broadcastPortForwards(targetId)
      }
    }
    if (wasReplaced(targetId, conn)) {
      broadcastClosedStale()
      throw new PortForwardTornDownError()
    }
    const serving = portForwardManager!
      .listForwards(targetId)
      .find(
        (forward) =>
          reaches(forward, wanted) && portForwardManager!.isForwardServing(forward.id, conn)
      )
    if (serving) {
      broadcastClosedStale()
      return { entry: serving, created: false }
    }
    const saved = findSavedForward(wanted, closedStale)
    const reservedLocalPorts = localPortsToAvoid(saved)
    let entry: PortForwardEntry
    try {
      entry = await startForward(wanted, conn, saved, reservedLocalPorts)
    } catch (error) {
      broadcastClosedStale()
      throw error
    }
    if (wasReplaced(targetId, conn)) {
      await portForwardManager!.removeForwardAndWait(entry.id)
      broadcastClosedStale()
      throw new PortForwardTornDownError()
    }
    clearForwardFailure(targetId, entry)
    if (saved) {
      clearForwardFailure(targetId, saved)
    }
    persistPortForwards(targetId, saved)
    broadcastPortForwards(targetId)
    return { entry, created: true }
  })
}
