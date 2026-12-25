import { getLocalPtyProvider } from '../../../providers/pty/registry'
import { rebindLocalProviderListeners } from '../../../ipc/pty/provider/listener-lifecycle'
import { checkDaemonHealth } from '../../health/daemon-health'
import { RetiredMacPrimaryBlockedError } from '../../executable-host/macos/macos-retired-primary'
import { getDaemonHistoryDir } from '../../launch/daemon-launch-paths'
import { legacyDaemonMayStillRun } from '../../launch/daemon-legacy-process-liveness'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  type DaemonSpawner
} from '../../launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import type { DaemonClient } from '../../transport/client/daemon-client'
import { adoptRetainedRelay, createLegacyDaemonAdapters } from '../routing/daemon-legacy-adapters'
import { discoverNewerProtocolHolds } from '../routing/daemon-newer-protocol-hold'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import { createCurrentDaemonAdapter } from './daemon-current-adapter'
import { installSeveredDaemonController } from './daemon-host-image-state'
import { installDaemonProvider } from './daemon-provider-state'
import {
  createSeveredDaemonController,
  hasSeveredDaemonBeenReplaced
} from './daemon-severed-restart'

type AdoptionOptIn = { onOnlyOlderDaemonsAdopted?: (error: unknown) => void }

/** A vetoed quit or a confirmed restart retries the other failures; an installed provider would end that. */
export const mayAdoptOlderDaemonsAfter = (
  error: unknown,
  launchSignal: AbortSignal,
  optIn: AdoptionOptIn
): boolean =>
  optIn.onOnlyOlderDaemonsAdopted !== undefined &&
  !launchSignal.aborted &&
  !(error instanceof RetiredMacPrimaryBlockedError)

/** Rethrows the start failure when no older daemon could be adopted. */
export async function adoptOlderDaemonsAfter(
  startError: unknown,
  spawner: DaemonSpawner,
  runtimeDir: string,
  isCanceled: () => boolean
): Promise<void> {
  const adopted =
    !isCanceled() &&
    (await adoptOlderDaemonsAlone(spawner, runtimeDir, isCanceled).catch((error: unknown) => {
      console.warn('[daemon] Could not adopt older terminal daemons:', error)
      return false
    }))
  if (!adopted) {
    throw startError
  }
}

/**
 * Older daemons run on their own, so their terminals stay reachable when the current daemon could not
 * start. Fresh terminals run in-process until it answers. False when no older daemon is live.
 */
async function adoptOlderDaemonsAlone(
  spawner: DaemonSpawner,
  runtimeDir: string,
  isCanceled: () => boolean
): Promise<boolean> {
  await discoverNewerProtocolHolds(runtimeDir)
  const legacy = await createLegacyDaemonAdapters(runtimeDir)
  if (legacy.length === 0) {
    return false
  }
  const endpoint = {
    socketPath: getDaemonSocketPath(runtimeDir),
    tokenPath: getDaemonTokenPath(runtimeDir)
  }
  const retained = new Set<DaemonClient>()
  const provider = new DegradedDaemonPtyProvider({
    current: createCurrentDaemonAdapter(spawner, endpoint, runtimeDir, getDaemonHistoryDir()),
    legacy,
    onLegacyRetainedForChats: (adapter) => adoptRetainedRelay(runtimeDir, retained, adapter),
    fallback: getLocalPtyProvider(),
    mayUnavailableCurrentRun: () => legacyDaemonMayStillRun(runtimeDir, PROTOCOL_VERSION),
    probeCurrentDaemonSpawn: async () =>
      hasSeveredDaemonBeenReplaced(getDaemonPidPath(runtimeDir)) &&
      (await checkDaemonHealth(endpoint.socketPath, endpoint.tokenPath)) === 'healthy'
  })
  await provider.discoverDaemonSessions()
  if (isCanceled()) {
    await provider.disconnectOnly()
    retained.forEach((client) => client.disconnect())
    return false
  }
  installDaemonProvider(spawner, provider, retained)
  installSeveredDaemonController(createSeveredDaemonController())
  rebindLocalProviderListeners()
  return true
}
