import type { DesktopPairingNotification } from '../../../shared/remote-runtime/pairing/desktop-pairing-notification'
import type { MobileRelayStatusDetail } from '../../../shared/remote-runtime/relay/mobile-relay-status'
import type { MobilePairingConnectionMode } from '../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { RuntimePairingReach } from '../../../shared/remote-runtime/pairing/runtime-pairing-reach'
import type { MobileRelayMintFailure } from '../../../shared/remote-runtime/relay/mobile-relay-mint-failure'
import type { RuntimeAccessGrant } from '../../../shared/remote-runtime/host-catalog/runtime-access-grants'
import type { RuntimeAccessMode } from '../../../shared/remote-runtime/pairing/runtime-access-mode'
import type {
  DeviceApprovalDecisionOutcome,
  DeviceApprovalPolicy,
  DeviceApprovalRequest
} from '../../../shared/remote-runtime/pairing/device-approval-contract'

export type MobileApi = {
  listNetworkInterfaces: () => Promise<{
    interfaces: {
      name: string
      address: string
      hasDefaultRoute?: boolean
      tunnel?: boolean
      tailscale?: boolean
    }[]
  }>
  getPairingQR: (args?: {
    address?: string
    connectionMode?: MobilePairingConnectionMode
    /** Relay only: false mints a code without a direct address; the listener stays on loopback. */
    localPath?: boolean
    rotate?: boolean
  }) => Promise<
    | {
        available: false
        reason?: string
        guidance?: string
        relayFailure?: MobileRelayMintFailure
      }
    | {
        available: true
        qrDataUrl: string | null
        /** Natural bitmap width and height in pixels. */
        qrSize: number | null
        qrError?: 'encoding_failed'
        pairingUrl: string
        /** Null when no direct address was advertised — the QR pairs over Relay alone. */
        endpoint: string | null
        deviceId: string
        connectionMode: MobilePairingConnectionMode
        /** Null when the code stays valid until scanned. */
        expiresAt: number | null
      }
  >
  getWindowsFirewallStatus: (args?: { address?: string }) => Promise<
    | { supported: false }
    | {
        supported: true
        port: number
        ruleAllowed: boolean
        blockingRuleDetected: boolean
        privateFirewallEnabled: boolean
        networkCategory: 'private' | 'public' | 'domain' | 'unknown'
        inspectionAvailable: boolean
      }
  >
  repairWindowsFirewall: () => Promise<
    { ok: true } | { ok: false; reason: 'cancelled' | 'failed' | 'unsupported' }
  >
  openWindowsNetworkSettings: () => Promise<boolean>
  getRuntimePairingUrl: (args?: {
    address?: string
    rotate?: boolean
    reach?: RuntimePairingReach
    access?: RuntimeAccessMode
  }) => Promise<
    | {
        available: false
        reason?: 'network_exposure_failed'
        guidance?: string
      }
    | {
        available: true
        pairingUrl: string
        webClientUrl: string | null
        endpoint: string
        deviceId: string
        expiresAt: number | null
      }
  >
  listDevices: () => Promise<{
    devices: {
      deviceId: string
      name: string
      pairedAt: number
      lastSeenAt: number
      usesLegacyEncryption?: boolean
      olderPairingMethod?: true
      keyFingerprint?: string
    }[]
  }>
  revokeDevice: (args: {
    deviceId: string
  }) => Promise<{ revoked: boolean; alreadyRevoked?: boolean }>
  listRuntimeAccessGrants: () => Promise<{ grants: RuntimeAccessGrant[] }>
  revokeRuntimeAccess: (args: {
    deviceId: string
  }) => Promise<{ revoked: boolean; alreadyRevoked?: boolean }>
  setRuntimeAccess: (args: {
    deviceId: string
    access: RuntimeAccessMode
  }) => Promise<{ updated: boolean }>
  listDeviceApprovals: () => Promise<{ requests: DeviceApprovalRequest[] }>
  decideDeviceApproval: (args: {
    code: string
    decision: 'approve' | 'deny'
  }) => Promise<DeviceApprovalDecisionOutcome>
  getDeviceApprovalPolicy: () => Promise<DeviceApprovalPolicy>
  setDeviceApprovalPolicy: (policy: DeviceApprovalPolicy) => Promise<DeviceApprovalPolicy>
  getRelayStatus: () => Promise<MobileRelayStatusDetail>
  onRelayStatusChanged: (callback: (detail: MobileRelayStatusDetail) => void) => () => void
  /** Fires when a paired phone or runtime grant changes so open lists can refetch. */
  onDevicesChanged: (callback: () => void) => () => void
  consumePendingUnpairedDeviceAuthFailure?: () => Promise<boolean>
  /** Fires (throttled, once per session) when an unpaired phone repeatedly fails direct-transport auth. */
  onUnpairedDeviceAuthFailure?: (callback: () => void) => () => void
  consumePendingPairingNotifications?: () => Promise<DesktopPairingNotification[]>
  /** Fires when a CLI-minted pairing offer is created or a newly paired device connects for the first time. */
  onPairingNotification?: (callback: () => void) => () => void
}
