import { translate } from '@/i18n/i18n'
import { encodePairingQrDataUrl } from '@/lib/remote-pairing/pairing-qr-data-url'
import type { PreloadApi } from '../../../../../preload/api-types'
import {
  PAIRED_DESKTOP_CREATE_MOBILE_OFFER_METHOD,
  PAIRED_DESKTOP_LIST_MOBILE_METHOD,
  PAIRED_DESKTOP_REVOKE_MOBILE_METHOD,
  type PairedDesktopMobileOfferResult
} from '../../../../../shared/remote-runtime/pairing/paired-desktop-mobile-offer-contract'
import { isRefusedByHost } from '#shared/older-versions/hosts-before'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { noopUnsubscribe } from '../web-storage'

type MobileApi = PreloadApi['mobile']

// The server refuses a session-only or relayed browser key; its own CLI can still pair a phone.
function isRefusedBrowser(error: unknown): boolean {
  return error instanceof Error && error.message.includes('runtime_device_required')
}

const getPairingQR: MobileApi['getPairingQR'] = async (args) => {
  let offer: PairedDesktopMobileOfferResult
  try {
    // Only the server chooses the address advertised to the phone.
    offer = await callRuntimeResult(PAIRED_DESKTOP_CREATE_MOBILE_OFFER_METHOD, {
      connectionMode: args?.connectionMode ?? 'local-only',
      ...(args?.rotate || args?.rotateFromDeviceId ? { rotate: true } : {})
    })
  } catch (error) {
    if (!isRefusedBrowser(error)) {
      throw error
    }
    return {
      available: false,
      reason: 'pair_from_terminal',
      guidance: translate(
        'components.mobile.web.pairFromTerminal',
        'To pair a phone with this server, open a terminal and run `orca pair --mobile`.'
      )
    }
  }
  if (!offer.available) {
    return offer
  }
  const qr = await encodePairingQrDataUrl(offer.pairingUrl)
  return {
    available: true,
    ...qr,
    ...(qr.qrDataUrl === null ? { qrError: 'encoding_failed' as const } : {}),
    pairingUrl: offer.pairingUrl,
    endpoint: null,
    deviceId: offer.deviceId,
    connectionMode: offer.connectionMode,
    expiresAt: offer.offerExpiresAt
  }
}

// Only the phones this browser paired: the server lists a caller's own.
const listDevices: MobileApi['listDevices'] = async () => {
  try {
    const { devices } = await callRuntimeResult(PAIRED_DESKTOP_LIST_MOBILE_METHOD)
    return { devices: devices.map((device) => ({ ...device, lastSeenAt: device.lastSeenAt ?? 0 })) }
  } catch (error) {
    // A browser that may not pair phones has none, nor has a server too old to list them.
    if (isRefusedBrowser(error) || isRefusedByHost(error)) {
      return { devices: [] }
    }
    throw error
  }
}

const revokeDevice: MobileApi['revokeDevice'] = async ({ deviceId }) => {
  const { status } = await callRuntimeResult(PAIRED_DESKTOP_REVOKE_MOBILE_METHOD, { deviceId })
  // 'not_found' is not "already removed": the phone may only have swapped its credential.
  return { revoked: status === 'revoked' }
}

export function createWebMobileApi(): Partial<PreloadApi> {
  return {
    mobile: {
      listNetworkInterfaces: () => Promise.resolve({ interfaces: [] }),
      getPairingQR,
      getWindowsFirewallStatus: () => Promise.resolve({ supported: false }),
      repairWindowsFirewall: () => Promise.resolve({ ok: false, reason: 'unsupported' }),
      openWindowsNetworkSettings: () => Promise.resolve(false),
      getRuntimePairingUrl: () => Promise.resolve({ available: false }),
      listDevices,
      revokeDevice,
      listRuntimeAccessGrants: () => Promise.resolve({ grants: [] }),
      revokeRuntimeAccess: () => Promise.resolve({ revoked: false }),
      getRelayStatus: () => Promise.resolve({ status: 'offline' as const }),
      onRelayStatusChanged: () => noopUnsubscribe,
      onDevicesChanged: () => noopUnsubscribe,
      consumePendingUnpairedDeviceAuthFailure: () => Promise.resolve(false),
      onUnpairedDeviceAuthFailure: () => noopUnsubscribe,
      consumePendingPairingNotifications: () => Promise.resolve([]),
      onPairingNotification: () => noopUnsubscribe
    }
  }
}
