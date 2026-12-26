import type { StoreParts } from '../../../persistence/loading-store/store-parts'
import { BrowserWindow, ipcMain } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { resolveManagedRuntimeEnvironment } from '../../../runtime/environments/managed-orcad/runtime-environment-managed-tunnel'
import { runtimeHostKeyFingerprint } from '../../../runtime/environments/catalog/runtime-environment-host-key'
import { getPreferredPairedRuntimeConnection } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  RUNTIME_ENVIRONMENT_PORT_FORWARDS_CHANGED_CHANNEL,
  type RuntimeEnvironmentPortForwardsChanged
} from '../../../../shared/remote-runtime/host-catalog/runtime-environment-port-forward-channel'
import {
  addPairedPortForward,
  closePairedPortForwards,
  configurePairedPortForwards,
  ensurePairedPortForward,
  forgetPairedPortForwards,
  listPairedPortForwards,
  pairedPortForwardEnvironmentIds,
  removePairedPortForward,
  resetPairedPortForwardTunnel,
  restorePairedPortForwards,
  updatePairedPortForward
} from '../../../ports/paired-forwards/paired-port-forwards'
import { wslHostSharesLoopback } from '../../../ports/paired-forwards/wsl-host-shared-loopback'
import { restorePairedPortForwardsWhenVerified } from '../../../ports/paired-forwards/wsl-mirrored-forward-migration'
import { readWslMirroredNetworking } from '../../../wsl/networking/wsl-mirrored-networking'
import {
  endPairedForwardSession,
  endPairedForwardSessionOnAbort
} from '../../../ports/paired-forwards/paired-port-forward-session-end'
import { abortWhenRendererGone } from '../../renderer-requests/renderer-lifetime-abort'
import {
  restoredPairedPortForwardMovesPending,
  takeRestoredPairedPortForwardMoves
} from '../../../ports/paired-forwards/paired-port-forward-saved'
import type { RuntimeHostStatusSnapshot } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import { onRuntimeEnvironmentStatusPublished } from '../../../runtime/environments/status/runtime-environment-status-owner'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  runtimeEnvironmentManualDisconnectReason
} from '../../../runtime/environments/connectivity/runtime-environment-manual-disconnect'
import { onRuntimeEnvironmentTransportGenerationRetired } from '../../../runtime/environments/connections/runtime-environment-transport-generation'
import { parseRelayedWslHostEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { trackRuntimeEnvironmentVerifiedTransitions } from '../../../runtime/environments/status/runtime-environment-verified-transitions'
import {
  forwardHostKnown,
  relayedWslForwardHostsOf,
  relayedWslForwardMachine,
  relayedWslForwardSubscribe,
  RELAYED_WSL_FORWARD_NEEDS_UPDATE
} from '../../../runtime/environments/relayed-wsl/relayed-wsl-port-forward-route'

const Port = lazyZodSchema(() => z.number().int().min(1).max(65_535))
const EnvironmentId = lazyZodSchema(() => z.string().trim().min(1).max(256))
const Label = lazyZodSchema(() => z.string().max(256).optional())
const Session = lazyZodSchema(() => z.string().min(1).max(128))
const ForwardSpec = lazyZodSchema(() =>
  z.object({
    environmentId: EnvironmentId,
    localPort: Port,
    remoteHost: z.string().max(256),
    remotePort: Port,
    label: Label
  })
)

// Set at registration, where the environment store's path is known.
let sharesLoopback = async (_environmentId: string): Promise<boolean> => false
let pairedHostKey = async (_environmentId: string): Promise<string> => {
  throw new Error('Port forwarding is not ready')
}

// A person's disconnect stops the server's forwards; a transport swap only redials them. Its own
// WSL hosts' forwards ride it, so they go the same way.
onRuntimeEnvironmentTransportGenerationRetired((environmentId) => {
  const hosts = [
    environmentId,
    ...relayedWslForwardHostsOf(environmentId, pairedPortForwardEnvironmentIds())
  ]
  const disconnected = isRuntimeEnvironmentManuallyDisconnected(environmentId)
  for (const id of hosts) {
    if (disconnected) {
      void closePairedPortForwards(id)
    } else {
      resetPairedPortForwardTunnel(id)
    }
  }
})

// Armed by registerRuntimeEnvironmentPortForwardHandlers; headless serve activates status
// without registering port forwards, so early verifies must not be swallowed before a window opens.
let onStatusPublished: ((snapshot: RuntimeHostStatusSnapshot) => void) | null = null

onRuntimeEnvironmentStatusPublished((snapshot) => {
  onStatusPublished?.(snapshot)
})

/** Forwards are made only from this renderer's gestures; paired servers and agents have no route here. */
export function registerRuntimeEnvironmentPortForwardHandlers(options: {
  getUserDataPath: () => string
  savedForwards: Pick<
    StoreParts['pairedPortForwards'],
    'getPairedPortForwards' | 'setPairedPortForwards'
  >
  getStatusSnapshots?: () => readonly RuntimeHostStatusSnapshot[]
}): void {
  pairedHostKey = async (environmentId) =>
    runtimeHostKeyFingerprint(
      getPreferredPairedRuntimeConnection(
        await resolveEnvironment(options.getUserDataPath(), environmentId)
      ).hostPublicKeyB64
    )
  // A relayed WSL host runs on another computer, so it never shares this one's loopback.
  sharesLoopback = async (environmentId) =>
    !parseRelayedWslHostEnvironmentId(environmentId) &&
    wslHostSharesLoopback({
      platform: process.platform,
      loadEnvironment: () => resolveEnvironment(options.getUserDataPath(), environmentId),
      mirrored: () => readWslMirroredNetworking()
    })
  configurePairedPortForwards({
    resolveConnection: async (environmentId, resolveOptions) => {
      // A relayed WSL host's forwards dial its machine, which relays them on to the host.
      const machine = relayedWslForwardMachine(environmentId)
      if (machine) {
        const connection = getPreferredPairedRuntimeConnection(
          await resolveEnvironment(options.getUserDataPath(), machine)
        )
        const background = resolveOptions?.background ?? true
        return {
          connection,
          subscribe: relayedWslForwardSubscribe(environmentId, connection, { background }),
          connectionWindowRefusal: RELAYED_WSL_FORWARD_NEEDS_UPDATE
        }
      }
      if (isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
        throw new Error(runtimeEnvironmentManualDisconnectReason(environmentId))
      }
      // Prepare managed SSH tunnels / WSL bridges only when dialing, not during lazy restore.
      const environment = resolveOptions?.prepare
        ? await resolveManagedRuntimeEnvironment(
            options.getUserDataPath(),
            environmentId,
            undefined,
            'network.portForward'
          )
        : await resolveEnvironment(options.getUserDataPath(), environmentId)
      return { connection: getPreferredPairedRuntimeConnection(environment) }
    },
    onChanged: publishPortForwardsChanged,
    saved: {
      all: () => options.savedForwards.getPairedPortForwards(),
      set: (environmentId, record) =>
        options.savedForwards.setPairedPortForwards(environmentId, record)
    }
  })
  // A relayed WSL host has no status of its own here: its saved forwards listen again (never dialing)
  // once its machine is back.
  const onRelayedWslVerified = trackRuntimeEnvironmentVerifiedTransitions((environmentId) => {
    for (const id of relayedWslForwardHostsOf(environmentId, pairedPortForwardEnvironmentIds())) {
      void restorePairedPortForwards(id)
    }
  })
  const onServerVerified = restorePairedPortForwardsWhenVerified({
    sharesLoopback: (environmentId) => sharesLoopback(environmentId),
    hostKey: (environmentId) => pairedHostKey(environmentId)
  })
  onStatusPublished = (snapshot) => {
    onRelayedWslVerified(snapshot)
    onServerVerified(snapshot)
  }
  // Servers already verified under headless serve won't emit a fresh transition when a window opens.
  for (const snapshot of options.getStatusSnapshots?.() ?? []) {
    onStatusPublished(snapshot)
  }
  ipcMain.handle('runtimeEnvironments:listPortForwards', () => listPairedPortForwards())
  ipcMain.handle('runtimeEnvironments:addPortForward', (_event, input: unknown) =>
    addPairedPortForward(ForwardSpec.parse(input))
  )
  ipcMain.handle('runtimeEnvironments:updatePortForward', (_event, input: unknown) =>
    updatePairedPortForward(ForwardSpec.extend({ id: z.string().min(1).max(64) }).parse(input))
  )
  ipcMain.handle('runtimeEnvironments:removePortForward', (_event, input: unknown) =>
    removePairedPortForward(z.object({ id: z.string().min(1).max(64) }).parse(input).id)
  )
  ipcMain.handle('runtimeEnvironments:ensurePortForward', (event, input: unknown) => {
    const args = z
      .object({
        environmentId: EnvironmentId,
        remotePort: Port,
        label: Label,
        session: Session.optional(),
        verify: z.boolean().optional()
      })
      .parse(input)
    if (args.session) {
      // A window that reloads, crashes or closes ends its sessions, so their forwards close too.
      const lifetime = abortWhenRendererGone(event.sender)
      endPairedForwardSessionOnAbort(args.session, lifetime.signal, lifetime.dispose)
    }
    return ensurePairedPortForward(args)
  })
  ipcMain.handle('runtimeEnvironments:wslHostSharesLoopback', (_event, input: unknown) =>
    sharesLoopback(z.object({ environmentId: EnvironmentId }).parse(input).environmentId)
  )
  ipcMain.handle('runtimeEnvironments:endPortForwardSession', (_event, input: unknown) =>
    endPairedForwardSession(z.object({ session: Session }).parse(input).session)
  )
  ipcMain.handle('runtimeEnvironments:takeRestoredPortForwardMoves', () =>
    takeRestoredPairedPortForwardMoves()
  )
}

/** The CLI can remove a pairing from the registry directly, even while this desktop is closed; its
 *  forwards stop listening here and are forgotten too. `known` is null when removal is unproven. */
export async function forgetPortForwardsOfRemovedEnvironments(
  known: ReadonlySet<string> | null
): Promise<void> {
  if (!known) {
    return
  }
  const removed = pairedPortForwardEnvironmentIds().filter((id) => !forwardHostKnown(id, known))
  await Promise.all(removed.map((id) => forgetPairedPortForwards(id))).catch((error: unknown) => {
    console.warn("[runtime-environments] Forgetting removed servers' forwards failed:", error)
  })
}

function publishPortForwardsChanged(environmentId: string): void {
  const payload: RuntimeEnvironmentPortForwardsChanged = {
    environmentId,
    forwards: listPairedPortForwards(environmentId),
    ...(restoredPairedPortForwardMovesPending() ? { movesPending: true as const } : {})
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue
    }
    try {
      window.webContents.send(RUNTIME_ENVIRONMENT_PORT_FORWARDS_CHANGED_CHANNEL, payload)
    } catch {
      // A renderer can disappear between isDestroyed() and send().
    }
  }
}
