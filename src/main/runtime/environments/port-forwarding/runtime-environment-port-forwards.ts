import type { StoreParts } from '../../../persistence/loading-store/store-parts'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { resolveManagedRuntimeEnvironment } from '../managed-orcad/runtime-environment-managed-tunnel'
import { runtimeHostKeyFingerprint } from '../catalog/runtime-environment-host-key'
import { getPreferredPairedRuntimeConnection } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeEnvironmentPortForwardsChanged } from '#shared/remote-runtime/host-catalog/runtime-environment-port-forward-channel'
import {
  closePairedPortForwards,
  configurePairedPortForwards,
  forgetPairedPortForwards,
  listPairedPortForwards,
  pairedPortForwardEnvironmentIds,
  resetPairedPortForwardTunnel,
  restorePairedPortForwards
} from '../../../ports/paired-forwards/paired-port-forwards'
import { wslHostSharesLoopback } from '../../../ports/paired-forwards/wsl-host-shared-loopback'
import { restorePairedPortForwardsWhenVerified } from '../../../ports/paired-forwards/wsl-mirrored-forward-migration'
import { readWslMirroredNetworking } from '../../../wsl/networking/wsl-mirrored-networking'
import { restoredPairedPortForwardMovesPending } from '../../../ports/paired-forwards/paired-port-forward-saved'
import type { RuntimeHostStatusSnapshot } from '#shared/remote-runtime/host-status/runtime-host-status'
import { onRuntimeEnvironmentStatusPublished } from '../status/runtime-environment-status-owner'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  runtimeEnvironmentManualDisconnectReason
} from '../connectivity/runtime-environment-manual-disconnect'
import { onRuntimeEnvironmentTransportGenerationRetired } from '../connections/runtime-environment-transport-generation'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { trackRuntimeEnvironmentVerifiedTransitions } from '../status/runtime-environment-verified-transitions'
import {
  forwardHostKnown,
  relayedWslForwardHostsOf,
  relayedWslForwardMachine,
  relayedWslForwardSubscribe,
  RELAYED_WSL_FORWARD_NEEDS_UPDATE
} from '../relayed-wsl/relayed-wsl-port-forward-route'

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

// Armed by configureRuntimeEnvironmentPortForwards; headless serve activates status
// without registering port forwards, so early verifies must not be swallowed before a window opens.
let onStatusPublished: ((snapshot: RuntimeHostStatusSnapshot) => void) | null = null

onRuntimeEnvironmentStatusPublished((snapshot) => {
  onStatusPublished?.(snapshot)
})

export type RuntimeEnvironmentPortForwardOptions = {
  getUserDataPath: () => string
  savedForwards: Pick<
    StoreParts['pairedPortForwards'],
    'getPairedPortForwards' | 'setPairedPortForwards'
  >
  getStatusSnapshots?: () => readonly RuntimeHostStatusSnapshot[]
}

export function configureRuntimeEnvironmentPortForwards(
  options: RuntimeEnvironmentPortForwardOptions,
  publishChanged: (change: RuntimeEnvironmentPortForwardsChanged) => void
): void {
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
    onChanged: (environmentId) =>
      publishChanged({
        environmentId,
        forwards: listPairedPortForwards(environmentId),
        ...(restoredPairedPortForwardMovesPending() ? { movesPending: true as const } : {})
      }),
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
}

/** Whether a WSL host's ports already answer on this computer. */
export function runtimeEnvironmentSharesLoopback(environmentId: string): Promise<boolean> {
  return sharesLoopback(environmentId)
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
