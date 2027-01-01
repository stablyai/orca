import { formatDeviceKeyFingerprint } from '../runtime/rpc/server/pairing/device-key-fingerprint'
import { usesLegacyE2EE } from '../runtime/rpc/server/pairing/device-sighting'
import type { IpcHandleListener, IpcHandleRegistrar } from './lazy-ipc-group'
import type { RuntimeAccessGrant } from '../../shared/remote-runtime/host-catalog/runtime-access-grants'
import { coordinateMobileQrRequests } from './mobile-qr-request'
import type { RuntimePairingReach } from '../../shared/remote-runtime/pairing/runtime-pairing-reach'
import {
  isPairedMobileDevice,
  isSupersededMobileTokenRow,
  type DeviceEntry
} from '../runtime/rpc/server/pairing/device-entry'
import {
  requestMobilePairingOffer,
  requestRuntimePairingOffer
} from '../runtime/rpc/server/pairing/pairing-offer-requests'
import {
  getPairingNetworkInterfaces,
  type NetworkInterface
} from '../runtime/rpc/server/pairing/network/pairing-network-interfaces'
import type { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import { encodeMobilePairingQr } from '../runtime/rpc/server/pairing/mobile-pairing-qr'
import { usesOlderPairingMethod } from '../runtime/rpc/server/pairing/pairing-ticket-exchange'
import {
  MOBILE_PAIRING_OFFER_TTL_MS,
  RUNTIME_PAIRING_OFFER_TTL_MS
} from '../runtime/rpc/server/pairing/pairing-offer-expiry'
import {
  getWebSocketPort,
  inspectWindowsMobileFirewall,
  repairWindowsMobileFirewall,
  type WindowsMobileFirewallEnvironment
} from '../runtime/rpc/server/pairing/network/windows-mobile-firewall'

function toRuntimeAccessGrant(
  device: DeviceEntry,
  devices: readonly DeviceEntry[]
): RuntimeAccessGrant {
  return {
    deviceId: device.deviceId,
    name: device.name,
    createdAt: device.pairedAt,
    lastSeenAt: device.lastSeenAt > 0 ? device.lastSeenAt : null,
    usesLegacyEncryption: usesLegacyE2EE(device),
    ...(usesOlderPairingMethod(device, devices) ? { olderPairingMethod: true as const } : {}),
    // Rows from before single-use links never had a ticket, and theirs still work.
    ...(device.ticketFirstSeenAt !== undefined && device.ticket !== true
      ? { linkUsedUp: true as const }
      : {})
  }
}

export function registerMobileHandlers(
  rpcServer: OrcaRuntimeRpcServer,
  firewallEnvironment: WindowsMobileFirewallEnvironment,
  isWindowRenderer: (sender: Parameters<IpcHandleListener>[0]['sender']) => boolean,
  ipc: IpcHandleRegistrar
): void {
  ipc.handle(
    'mobile:listNetworkInterfaces',
    async (): Promise<{ interfaces: NetworkInterface[] }> => ({
      interfaces: await getPairingNetworkInterfaces(rpcServer.getNetworkExposureBindHost())
    })
  )

  ipc.handle(
    'mobile:getPairingQR',
    coordinateMobileQrRequests(async (args, isCurrent) => {
      const offer = await requestMobilePairingOffer(rpcServer, {
        address: args.address,
        connectionMode: args.connectionMode,
        localPath: args.localPath,
        rotate: args.rotate,
        rotateFromDeviceId: args.rotateFromDeviceId,
        isCurrent,
        offerTtlMs: MOBILE_PAIRING_OFFER_TTL_MS
      })
      if (!isCurrent()) {
        return { available: false as const }
      }
      if (!offer.available) {
        // Preserve relay mint failures instead of silently presenting a LAN offer under the Relay label.
        return {
          available: false as const,
          reason: offer.reason,
          guidance: offer.guidance,
          ...(offer.relayFailure ? { relayFailure: offer.relayFailure } : {})
        }
      }

      const qr = await encodeMobilePairingQr(offer.pairingUrl)

      return {
        available: true as const,
        qrDataUrl: qr.ok ? qr.qrDataUrl : null,
        qrSize: qr.ok ? qr.qrSize : null,
        ...(!qr.ok ? { qrError: qr.reason } : {}),
        pairingUrl: offer.pairingUrl,
        endpoint: offer.endpoint,
        deviceId: offer.deviceId,
        connectionMode: offer.connectionMode,
        expiresAt: offer.offerExpiresAt
      }
    })
  )

  ipc.handle(
    'mobile:getRuntimePairingUrl',
    async (_event, args?: { address?: string; rotate?: boolean; reach?: RuntimePairingReach }) => {
      const direct = await requestRuntimePairingOffer(rpcServer, {
        address: args?.address,
        rotate: args?.rotate,
        reach: args?.reach,
        offerTtlMs: RUNTIME_PAIRING_OFFER_TTL_MS
      })
      const offer = direct.available ? await rpcServer.withTestRelayInvite(direct) : direct
      if (!offer.available) {
        // Preserve actionable widening failure guidance rather than generic unavailability.
        return offer.reason === 'network_exposure_failed'
          ? { available: false as const, reason: offer.reason, guidance: offer.guidance }
          : { available: false as const }
      }

      return {
        available: true as const,
        pairingUrl: offer.pairingUrl,
        webClientUrl: offer.webClientUrl,
        endpoint: offer.endpoint,
        deviceId: offer.deviceId,
        expiresAt: offer.offerExpiresAt
      }
    }
  )

  ipc.handle('mobile:listDevices', () => {
    const registry = rpcServer.getDeviceRegistry()
    if (!registry) {
      return { devices: [] }
    }
    const all = registry.listDevices()
    return {
      devices: all
        .filter((d) => isPairedMobileDevice(d) && !isSupersededMobileTokenRow(d, all))
        .map((d) => {
          const keyFingerprint = formatDeviceKeyFingerprint(d.devicePublicKeyB64)
          return {
            deviceId: d.deviceId,
            name: d.name,
            pairedAt: d.pairedAt,
            lastSeenAt: d.lastSeenAt,
            usesLegacyEncryption: usesLegacyE2EE(d),
            ...(d.accountPhone ? { signedIn: true as const } : {}),
            ...(usesOlderPairingMethod(d, all) ? { olderPairingMethod: true as const } : {}),
            ...(keyFingerprint ? { keyFingerprint } : {})
          }
        })
    }
  })

  ipc.handle('mobile:listRuntimeAccessGrants', () => {
    const registry = rpcServer.getDeviceRegistry()
    if (!registry) {
      return { grants: [] }
    }
    // Runtime links are bearer credentials immediately, so unconnected grants must remain revocable.
    const all = registry.listDevices({ fresh: true })
    return {
      grants: all
        // A relayed client's child is its desktop's to manage, and goes with that desktop's grant.
        .filter((d) => d.scope === 'runtime' && d.parentDeviceId === undefined)
        .sort((a, b) => b.pairedAt - a.pairedAt)
        .map((d) => toRuntimeAccessGrant(d, all))
    }
  })

  ipc.handle('mobile:revokeDevice', async (_event, args: { deviceId: string }) => {
    const registry = rpcServer.getDeviceRegistry()
    if (!registry) {
      return { revoked: false }
    }
    const { revoked, ...rest } = await rpcServer.revokeMobileDevice(args.deviceId)
    if (
      !revoked &&
      registry.isReadable() &&
      !registry.listDevices({ fresh: true }).some((device) => device.deviceId === args.deviceId)
    ) {
      return { revoked: false, alreadyRevoked: true }
    }
    return { revoked, ...rest }
  })

  ipc.handle('mobile:revokeRuntimeAccess', (_event, args: { deviceId: string }) => {
    const registry = rpcServer.getDeviceRegistry()
    if (!registry) {
      return { revoked: false }
    }
    const revoked = rpcServer.revokeRuntimeAccess(args.deviceId)
    if (
      !revoked &&
      registry.isReadable() &&
      !registry.listDevices({ fresh: true }).some((device) => device.deviceId === args.deviceId)
    ) {
      return { revoked: false, alreadyRevoked: true }
    }
    return { revoked }
  })

  ipc.handle('mobile:getWindowsFirewallStatus', (_event, args?: { address?: string }) => {
    const port = getWebSocketPort(rpcServer.getWebSocketEndpoint())
    return inspectWindowsMobileFirewall(port, args?.address, firewallEnvironment)
  })

  ipc.handle('mobile:repairWindowsFirewall', (event) => {
    if (!isWindowRenderer(event.sender)) {
      return { ok: false as const, reason: 'unsupported' as const }
    }
    // Firewall repair derives privileged inputs from runtime state, never renderer payloads.
    const port = getWebSocketPort(rpcServer.getWebSocketEndpoint())
    return repairWindowsMobileFirewall(port, firewallEnvironment)
  })
}
