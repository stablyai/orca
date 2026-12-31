/**
 * Every SSH target's legacy relay bridge, and the one seam the rest of main calls.
 * COMPAT(legacy-relay-bridge): revisit 2027-01-15.
 */
import type {
  LegacyRelayBridgeAttachResult,
  LegacyRelayBridgeCloseResult,
  LegacyRelayBridgedPane
} from '#shared/remote-runtime/relay/legacy-relay-bridge-contract'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import type { SshConnection } from '../../connection/ssh-connection'
import { waitForSentinel } from '../handshake/ssh-relay-sentinel'
import { LegacyRelayClient } from './legacy-relay-client'
import { createLegacyRelayCliServer } from '../cli/legacy-relay-cli-server'
import { listLegacyRelayEndpoints, posixEndpointExited } from '../endpoints/lazy-relay-endpoints'
import { LegacyRelayTargetBridge } from './legacy-relay-target-bridge'
import type { LegacyRelayBridgeHost } from './legacy-relay-target-bridge-contract'
import { LegacyRelayHiddenOutput } from './legacy-relay-hidden-output'
import { LegacyRelayPaneStops, type LegacyRelayStopProof } from './legacy-relay-pane-stops'
import { reportDailyRelayActivity, watchDailyRelayActivity } from './legacy-relay-daily-activity'
import {
  bridgeableLeasesByRelayId,
  isBridgeableLease,
  listedLeasesByRelayId
} from './legacy-relay-bridge-leases'
import { LegacyRelayPaneOwners } from './legacy-relay-pane-owners'
import { noteBridgedExit, settleBridgedExits } from './legacy-relay-move-retry'
import { legacyRelayChannels } from './legacy-relay-bridge-connections'
import { PtyExitProof } from '../../../pty/process-retirement/pty-exit-proof'

export type { LegacyRelayBridgeHost }

/** How long a connect waits for the first look at its relays before publishing the host. */
const START_BUDGET_MS = 20_000
/** How long an attach waits for a target whose connection is still coming up. */
const CONNECTION_WAIT_MS = 20_000

let host: LegacyRelayBridgeHost | null = null
let hiddenOutput: LegacyRelayHiddenOutput | null = null
const bridges = new Map<string, LegacyRelayTargetBridge>()
/** Hold disconnected panes unverifiable until their host answers or leases end; loss of contact never proves exit. */
const heldPanes = new Map<string, LegacyRelayBridgedPane[]>()
const paneStops = new Map<string, LegacyRelayPaneStops>()
/** Each target's relay-id owners, which outlive a bridge: a reconnect must not forget them. */
const paneOwners = new Map<string, LegacyRelayPaneOwners>()

export function installLegacyRelayBridge(next: LegacyRelayBridgeHost | null): void {
  for (const bridge of bridges.values()) {
    bridge.dispose()
  }
  bridges.clear()
  legacyRelayChannels.dispose()
  heldPanes.clear()
  paneOwners.clear()
  paneStops.forEach((stops) => stops.dispose())
  paneStops.clear()
  watchDailyRelayActivity(next, () =>
    [...bridges].map(
      ([id, bridge]) => [id, bridge.livePaneCount(), bridge.bridgedNodeMajor()] as const
    )
  )
  host = next
  hiddenOutput = next
    ? new LegacyRelayHiddenOutput({
        onData: next.onData,
        onReplay: next.onReplay,
        reread: rereadLegacyRelayScreen
      })
    : null
}

/** Panes it serves, or closed tabs' stops it still owes. */
function hasListedLeases(targetId: string): boolean {
  return listedLeasesByRelayId(host?.leases(targetId) ?? []).size > 0
}

function bridgeFor(targetId: string): LegacyRelayTargetBridge | null {
  const existing = bridges.get(targetId)
  if (existing || !host) {
    return existing ?? null
  }
  const installed = host
  const clientInstanceId = `orca-legacy-relay-bridge:${targetId}`
  const connection = (): SshConnection => {
    const conn = installed.connection(targetId)
    if (!conn) {
      throw new Error('ssh_connection_unavailable')
    }
    return conn
  }
  const channels = legacyRelayChannels.for(targetId, () => installed.connection(targetId))
  const remoteCli = installed.remoteCli
  const cliServer = remoteCli
    ? createLegacyRelayCliServer({
        targetId,
        runtime: remoteCli.runtime,
        remoteCliControl: () => remoteCli.allowed(targetId),
        livePane: (paneKey) => bridge.livePaneForKey(paneKey)
      })
    : undefined
  const bridge: LegacyRelayTargetBridge = new LegacyRelayTargetBridge({
    targetId,
    leases: () => installed.leases(targetId),
    retireLease: (relayPtyId, proof) =>
      installed.retireLease(targetId, relayPtyId, PtyExitProof.from(proof, undefined)),
    listEndpoints: async (signal) => {
      const conn = installed.connection(targetId)
      return conn ? listLegacyRelayEndpoints(conn, targetId, signal) : { kind: 'unverifiable' }
    },
    openClient: (endpoint, resume) =>
      LegacyRelayClient.open({
        clientInstanceId,
        resume,
        cliServer,
        openTransport: async () =>
          waitForSentinel(
            await channels.open(endpoint.connectCommand ?? '', {
              wrapCommand: endpoint.wrapCommand
            })
          )
      }),
    endpointExited: (endpoint) => posixEndpointExited(connection(), endpoint),
    onPanesChanged: () => {
      // A running bridge's own listing answers for its target; a disposed one's does not.
      if (bridges.get(targetId) === bridge) {
        heldPanes.delete(targetId)
        stopsFor(targetId).flush(bridge)
        reportDailyRelayActivity(
          targetId,
          bridge.livePaneCount(),
          installed.report,
          bridge.bridgedNodeMajor()
        )
        settleBridgedExits(bridge, () => !bridge.snapshot().length && !hasListedLeases(targetId))
      }
      installed.onPanesChanged(legacyRelayBridgedPanes())
    },
    onData: (ptyId, data) => hiddenOutput?.onData(ptyId, data),
    onExit: (ptyId, code) => {
      hiddenOutput?.forget(ptyId)
      stopsFor(targetId).exited(ptyId)
      installed.onExit(ptyId, code)
    },
    onTerminalExited: (endpoint) =>
      noteBridgedExit(bridge, targetId, installed, bridge.nodeMajorForEndpoint(endpoint)),
    owners: ownersFor(targetId)
  })
  bridges.set(targetId, bridge)
  return bridge
}

function ownersFor(targetId: string): LegacyRelayPaneOwners {
  const owners = paneOwners.get(targetId) ?? new LegacyRelayPaneOwners()
  paneOwners.set(targetId, owners)
  return owners
}

function stopsFor(targetId: string): LegacyRelayPaneStops {
  const existing = paneStops.get(targetId)
  if (existing) {
    return existing
  }
  const created = new LegacyRelayPaneStops(targetId, () => host)
  paneStops.set(targetId, created)
  return created
}

/** List surviving legacy terminals before managed-server connect lets the renderer remount them. */
export async function startLegacyRelayBridge(targetId: string): Promise<void> {
  if (!hasListedLeases(targetId)) {
    // Leases retired while hung up publish nothing themselves; this connect is the next answer.
    releaseHeldPanes(targetId)
    return
  }
  const bridge = bridgeFor(targetId)
  if (!bridge) {
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    bridge.refresh().catch((error: unknown) => {
      console.warn(`[ssh] Legacy relay bridge could not look at ${targetId}:`, error)
    }),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, START_BUDGET_MS)
    })
  ])
  clearTimeout(timer)
  const live = bridge.livePaneCount()
  if (live > 0) {
    host?.report(targetId, 'connected', live, bridge.bridgedNodeMajor())
  }
}

export function stopLegacyRelayBridge(targetId: string): void {
  const bridge = bridges.get(targetId)
  if (bridge) {
    const held = bridge.snapshot().map((pane) => ({ ...pane, state: 'unverifiable' as const }))
    if (held.length > 0) {
      heldPanes.set(targetId, held)
    }
    bridges.delete(targetId)
    // Disposing publishes the list, now with the held panes instead of the bridge's.
    bridge.dispose()
  }
  legacyRelayChannels.dispose(targetId)
}

/** The target and its leases are gone, so nothing it served is held any longer. */
export function forgetLegacyRelayTarget(targetId: string): void {
  stopLegacyRelayBridge(targetId)
  releaseHeldPanes(targetId)
  paneStops.get(targetId)?.dispose()
  paneStops.delete(targetId)
  paneOwners.delete(targetId)
}

function releaseHeldPanes(targetId: string): void {
  if (heldPanes.delete(targetId)) {
    host?.onPanesChanged(legacyRelayBridgedPanes())
  }
}

export function legacyRelayBridgedPanes(): LegacyRelayBridgedPane[] {
  return [
    ...[...bridges.values()].flatMap((bridge) => bridge.snapshot()),
    ...[...heldPanes].flatMap(([targetId, panes]) => stillLeased(targetId, panes))
  ]
}

function stillLeased(targetId: string, panes: LegacyRelayBridgedPane[]): LegacyRelayBridgedPane[] {
  const leased = bridgeableLeasesByRelayId(host?.leases(targetId) ?? [])
  return panes.filter((pane) => leased.has(parseAppSshPtyId(pane.ptyId)?.relayPtyId ?? ''))
}

export async function attachLegacyRelayPane(
  ptyId: string,
  replayInStream: boolean | ((ptyId: string, replay: string) => void) = false
): Promise<LegacyRelayBridgeAttachResult> {
  const targetId = parseAppSshPtyId(ptyId)?.connectionId
  const serves = targetId ? host?.leases(targetId).some(isBridgeableLease) : false
  // A closed tab's pane whose stop is owed is never served again.
  if (!targetId || !serves || stopsFor(targetId).owes(ptyId)) {
    return { status: 'not-bridged' }
  }
  const bridge = bridgeFor(targetId)
  if (!bridge) {
    return { status: 'not-bridged' }
  }
  // A pane can mount before its host's connect finishes; the bridge keeps retrying until it can ask.
  if (!(await waitForConnection(targetId))) {
    void bridge.refresh()
    return { status: 'unverifiable' }
  }
  const result = await bridge.attach(ptyId, (replay) => {
    hiddenOutput?.screenSent(ptyId)
    // Replay in stream order so screen clear cannot erase newer relay output.
    if (typeof replayInStream === 'function') {
      replayInStream(ptyId, replay)
    } else if (replayInStream) {
      host?.onReplay(ptyId, replay)
    }
  })
  return replayInStream && result.status === 'attached' ? { ...result, replay: '' } : result
}

/** Re-reads a live pane's screen through the same attach a reconnect uses. */
async function rereadLegacyRelayScreen(
  ptyId: string,
  atSnapshot: (replay: string) => void
): Promise<void> {
  const bridge = bridgeForPty(ptyId)
  const result = await bridge?.attach(ptyId, atSnapshot)
  if (result?.status === 'attached') {
    // This screen read is not a viewer; release the attach acquisition.
    bridge?.detach(ptyId, result.acquisitionId)
  }
}

async function waitForConnection(targetId: string): Promise<boolean> {
  const deadline = Date.now() + CONNECTION_WAIT_MS
  while (!host?.connection(targetId)) {
    if (Date.now() >= deadline || !host) {
      return false
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  return true
}

function bridgeForPty(ptyId: string): LegacyRelayTargetBridge | undefined {
  const targetId = parseAppSshPtyId(ptyId)?.connectionId
  return targetId ? bridges.get(targetId) : undefined
}

export function writeLegacyRelayPane(ptyId: string, data: string): void {
  bridgeForPty(ptyId)?.write(ptyId, data)
}

export function resizeLegacyRelayPane(ptyId: string, cols: number, rows: number): void {
  bridgeForPty(ptyId)?.resize(ptyId, cols, rows)
}

export function setLegacyRelayOutputPaused(id: string, paused: boolean, replay = false): void {
  hiddenOutput?.setPaused(id, paused, replay)
}

/** Its tab closed: the relay stops the shell, or is asked once it can be reached. */
export async function closeLegacyRelayPane(ptyId: string): Promise<LegacyRelayBridgeCloseResult> {
  const targetId = parseAppSshPtyId(ptyId)?.connectionId
  if (!targetId || !host || !hasListedLeases(targetId)) {
    return { status: 'not-bridged' }
  }
  // Persist now; next host connect sends the owed stop.
  return stopsFor(targetId).stop(ptyId, host.connection(targetId) ? bridgeFor(targetId) : null)
}

/** A close that settles only on the relay's exit proof, by the deadline. */
export async function stopLegacyRelayPaneAndWait(
  ptyId: string,
  deadlineMs: number
): Promise<LegacyRelayStopProof | null> {
  const targetId = parseAppSshPtyId(ptyId)?.connectionId
  const bridge = targetId && host?.connection(targetId) ? bridgeFor(targetId) : null
  return targetId && host ? stopsFor(targetId).stopAndWait(ptyId, bridge, deadlineMs) : null
}

export function detachLegacyRelayPane(ptyId: string, acquisitionId: number): void {
  bridgeForPty(ptyId)?.detach(ptyId, acquisitionId)
}
