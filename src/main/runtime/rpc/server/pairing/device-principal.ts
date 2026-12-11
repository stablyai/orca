import { isTestRelayRuntimeDevice } from '../../../../../shared/remote-runtime/pairing/runtime-relay-endpoint'
import type { DeviceEntry } from './device-entry'
import type { BotShareCallerScope, RpcCallerScope } from '../../callers/rpc-caller-scope'
import { projectScopeOfDevice, type ProjectAccessSource } from './device-project-access'
import type { BotShareDevice, BotShareGrant } from './bot-share-device-store'
import type { E2EEAuthenticatedDevice } from '../mobile-e2ee-authenticated-device'
import { deviceTokenHashOf, hashPairingToken } from './device-token-hash'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { unshippedTestSwitchOn } from '../../../../../shared/app-lifecycle/unshipped-test-switch'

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

// Dev-only rig switch: a paired desktop calls as a teammate with the workspace tier.
const PAIRED_DEVICE_AS_TEAMMATE_TEST_SWITCH = 'ORCA_TEST_PAIRED_DEVICE_AS_TEAMMATE'

/** `projectAccess`: where the device's shared projects are read (the registry); a device with only
 *  some projects gets a project-scoped caller scope (project-scoped-methods.ts). */
export function callerScopeOf(
  device: DeviceEntry,
  hasUpgradeOrigin = false,
  projectAccess?: ProjectAccessSource | null
): RpcCallerScope {
  const projects = projectAccess ? projectScopeOfDevice(projectAccess, device) : undefined
  if (projects) {
    return device.scope === 'mobile'
      ? { kind: 'mobile', delegated: device.parentDeviceId !== undefined, projects }
      : {
          kind: 'runtime-paired',
          grants: device.grants ?? [],
          projects,
          ...(hasUpgradeOrigin || device.ephemeral || device.delegatedBrowser
            ? { browser: true }
            : {})
        }
  }
  if (device.scope === 'runtime' && unshippedTestSwitchOn(PAIRED_DEVICE_AS_TEAMMATE_TEST_SWITCH)) {
    return {
      kind: 'bot-share',
      botId: '',
      accountId: device.deviceId,
      workspaceTier: true
    }
  }
  // WebSocket browsers send an Origin on upgrade, and the host marks session-only browser keys.
  return device.scope === 'mobile'
    ? { kind: 'mobile', delegated: device.parentDeviceId !== undefined }
    : {
        kind: 'runtime-paired',
        grants: device.grants ?? [],
        ...(hasUpgradeOrigin || device.ephemeral || device.delegatedBrowser
          ? { browser: true }
          : {}),
        ...(isTestRelayRuntimeDevice(device) ? { relayCredentialSelf: true as const } : {})
      }
}

/** A share device signs in by key alone, so it is its own client and federation owner. */
export function botSharePrincipalOf(
  device: BotShareDevice
): DevicePrincipal & { botShare: BotShareGrant } {
  return {
    deviceId: device.deviceId,
    scope: device.scope,
    clientId: device.deviceId,
    callerFingerprint: fingerprintAuthenticatedPairingCredential(`bot-share:${device.deviceId}`),
    credentialRevision: 0,
    botShare: { botId: device.botId, accountId: device.accountId }
  }
}

/** The one place a share device's scope is stamped: who it acts for, and whether its Orca (by the
 *  capabilities its handshake sent) works in the agent's workspaces. */
export function botShareCallerScopeOf(
  device: BotShareDevice,
  clientCapabilities: readonly string[] | undefined
): BotShareCallerScope {
  return {
    kind: 'bot-share',
    botId: device.botId,
    accountId: device.accountId,
    ...(clientCapabilities?.includes(BOTS_SHARE_WORKSPACES_CAPABILITY)
      ? { workspaceTier: true as const }
      : {})
  }
}

/** `projectAccess`: where the device's effective access is read, so auth can refuse what a
 *  project-scoped pairing may not name (a teammate's workspace). */
export function toAuthenticatedDevice(
  device: DeviceEntry,
  projectAccess: Pick<ProjectAccessSource, 'effectiveProjectAccessOf'>,
  presentedToken?: string
): E2EEAuthenticatedDevice {
  const deviceToken = presentedToken ?? device.token
  const access = projectAccess.effectiveProjectAccessOf(device)
  return {
    ...devicePrincipalOf(device, deviceToken),
    pairingReach: device.pairingReach,
    ...(deviceToken !== undefined ? { deviceToken } : {}),
    ...(device.parentDeviceId !== undefined ? { parentDeviceId: device.parentDeviceId } : {}),
    ...(access !== undefined ? { projectAccess: access } : {})
  }
}
export function fingerprintAuthenticatedPairingCredential(token: string): string {
  return hashPairingToken(token)
}
