import type { DeviceEntry } from './device-entry'
import type { RpcCallerScope } from '../../callers/rpc-caller-scope'
import type { E2EEAuthenticatedDevice } from '../mobile-e2ee-authenticated-device'
import { deviceTokenHashOf, hashPairingToken } from './device-token-hash'

/** Socket revoke/close uses deviceId; per-client drivers, dictation and file grants use clientId. */
export type DevicePrincipal = {
  deviceId: string
  scope: DeviceEntry['scope']
  // Shipped phones use bearer tokens in terminal client.id; keyed rows use device ids.
  clientId: string
  callerFingerprint: string
  credentialRevision: number
}

export function devicePrincipalOf(device: DeviceEntry, presentedToken?: string): DevicePrincipal {
  return {
    deviceId: device.deviceId,
    scope: device.scope,
    clientId: presentedToken ?? device.token ?? device.deviceId,
    callerFingerprint:
      device.callerFingerprint ??
      deviceTokenHashOf(device) ??
      fingerprintAuthenticatedPairingCredential(presentedToken ?? `device:${device.deviceId}`),
    credentialRevision: device.credentialRevision ?? 0
  }
}

export function callerScopeOf(device: DeviceEntry, hasUpgradeOrigin: boolean): RpcCallerScope {
  // WebSocket browsers send an Origin on upgrade, and the host marks session-only browser keys.
  return device.scope === 'mobile'
    ? { kind: 'mobile', delegated: device.parentDeviceId !== undefined }
    : {
        kind: 'runtime-paired',
        grants: device.grants ?? [],
        ...(hasUpgradeOrigin || device.ephemeral ? { browser: true } : {})
      }
}

export function toAuthenticatedDevice(
  device: DeviceEntry,
  presentedToken?: string
): E2EEAuthenticatedDevice {
  const deviceToken = presentedToken ?? device.token
  return {
    ...devicePrincipalOf(device, deviceToken),
    pairingReach: device.pairingReach,
    ...(deviceToken !== undefined ? { deviceToken } : {})
  }
}

export function fingerprintAuthenticatedPairingCredential(token: string): string {
  return hashPairingToken(token)
}
