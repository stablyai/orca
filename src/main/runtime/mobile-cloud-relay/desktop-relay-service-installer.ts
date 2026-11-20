import type { MobileRelayPairingProvider } from '../rpc/server/runtime-rpc-pairing-types'
import type { DesktopRelayService } from './desktop-relay-service'
import { errorMessage } from '../../../shared/errors/error-message'

type RelayProviderHost = {
  setMobileRelayPairingProvider(provider: MobileRelayPairingProvider | null): void
}

export type DesktopRelayServiceInstallerOptions = {
  runtimeRpc: RelayProviderHost
  // App-owned fetchers must not run ahead of the persisted proxy.
  whenNetworkReady: Promise<unknown>
  // Quit/relaunch fencing: a fenced host never installs a new service.
  isFenced: () => boolean
  // Returns null when this build has no cloud auth; throws on a failed construction.
  create: () => Promise<DesktopRelayService | null> | DesktopRelayService | null
  onInstalled: (service: DesktopRelayService) => void
}

export type DesktopRelayServiceInstaller = {
  ensure(): Promise<boolean>
  // Sign-out: refuse installs, including one already waiting, until the next auth change.
  suspend(): void
  authChanged(): Promise<boolean>
  stop(): void
}

function pairingProviderFor(service: DesktopRelayService): MobileRelayPairingProvider {
  return {
    createPairingRelay: (relayDeviceId) => service.createPairingRelay(relayDeviceId),
    onDeviceRevokeQueued: (item) => service.onDeviceRevokeQueued(item),
    onDemandStateChanged: () => service.demandStateChanged(),
    getEndpoints: (context, params) => service.getEndpoints(context, params),
    provisionRelay: (context, params) => service.provisionRelay(context, params)
  }
}

// Demand retries construction after proxy/auth readiness; one failed launch install must not require restart.
export function createDesktopRelayServiceInstaller(
  options: DesktopRelayServiceInstallerOptions
): DesktopRelayServiceInstaller {
  let installed: DesktopRelayService | null = null
  let pending: Promise<boolean> | null = null
  let suspended = false
  let stopped = false
  const install = async (): Promise<boolean> => {
    await options.whenNetworkReady
    if (installed || suspended || stopped || options.isFenced()) {
      return installed !== null
    }
    try {
      const service = await options.create()
      if (!service) {
        return false
      }
      if (installed || suspended || options.isFenced()) {
        // Construction already subscribed it to system wakes.
        service.stop()
        return installed !== null
      }
      installed = service
      options.onInstalled(service)
      options.runtimeRpc.setMobileRelayPairingProvider(pairingProviderFor(service))
      service.start()
      return true
    } catch (error) {
      console.warn('[relay] Desktop relay startup unavailable:', errorMessage(error))
      return false
    }
  }
  const ensure = (): Promise<boolean> => {
    if (installed) {
      return Promise.resolve(true)
    }
    pending ??= install().finally(() => {
      pending = null
    })
    return pending
  }
  return {
    ensure,
    suspend: () => {
      suspended = true
    },
    stop: () => {
      stopped = true
      installed?.stop()
      installed = null
      options.runtimeRpc.setMobileRelayPairingProvider(null)
    },
    authChanged: () => {
      suspended = false
      return ensure()
    }
  }
}
