import type { DeviceEntry } from './device-entry'
import type { RpcCallerScope } from '../../callers/rpc-caller-scope'
import { createHash } from 'node:crypto'

/** Socket revoke/close uses deviceId; per-client drivers, dictation and file grants use clientId. */
export type DevicePrincipal = {
  deviceId: string
  scope: DeviceEntry['scope']
  // Shipped phones use bearer tokens in terminal client.id; keyed rows use device ids.
  clientId: string
  callerFingerprint: string
  credentialRevision: number
}

export function devicePrincipalOf(device: DeviceEntry): DevicePrincipal {
  return {
    deviceId: device.deviceId,
    scope: device.scope,
    clientId: device.token ?? device.deviceId,
    callerFingerprint:
      device.callerFingerprint ??
      fingerprintAuthenticatedPairingCredential(device.token ?? `device:${device.deviceId}`),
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

export function fingerprintAuthenticatedPairingCredential(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}
