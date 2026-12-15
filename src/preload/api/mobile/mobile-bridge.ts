import { ipcRenderer } from 'electron'
import type { DesktopPairingNotification } from '../../../shared/remote-runtime/pairing/desktop-pairing-notification'
import type { MobileRelayStatusDetail } from '../../../shared/remote-runtime/relay/mobile-relay-status'
import type { MobilePairingConnectionMode } from '../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { RuntimePairingReach } from '../../../shared/remote-runtime/pairing/runtime-pairing-reach'
import type { MobileRelayMintFailure } from '../../../shared/remote-runtime/relay/mobile-relay-mint-failure'
import type { RuntimeAccessMode } from '../../../shared/remote-runtime/pairing/runtime-access-mode'
import type { PreloadApi } from '../../api-types'

export const mobileApi = {
  listNetworkInterfaces: (): Promise<{
    interfaces: { name: string; address: string; hasDefaultRoute?: boolean; tunnel?: boolean }[]
  }> => ipcRenderer.invoke('mobile:listNetworkInterfaces'),

  getPairingQR: (args?: {
    address?: string
    connectionMode?: MobilePairingConnectionMode
    /** Relay only: false mints a code without a direct address; the listener stays on loopback. */
    localPath?: boolean
    rotate?: boolean
  }): Promise<
    | {
        available: false
        reason?: string
        guidance?: string
        relayFailure?: MobileRelayMintFailure
      }
    | {
        available: true
        qrDataUrl: string | null
        qrSize: number | null
        qrError?: 'encoding_failed'
        pairingUrl: string
        endpoint: string | null
        deviceId: string
        connectionMode: MobilePairingConnectionMode
        expiresAt: number | null
      }
  > => ipcRenderer.invoke('mobile:getPairingQR', args),

  getWindowsFirewallStatus: (args?: { address?: string }) =>
    ipcRenderer.invoke('mobile:getWindowsFirewallStatus', args),

  repairWindowsFirewall: () => ipcRenderer.invoke('mobile:repairWindowsFirewall'),

  openWindowsNetworkSettings: () => ipcRenderer.invoke('mobile:openWindowsNetworkSettings'),

  getRuntimePairingUrl: (args?: {
    address?: string
    rotate?: boolean
    // Gate host-wide exposure on the chosen reach: a loopback address may front an SSH tunnel.
    reach?: RuntimePairingReach
    access?: RuntimeAccessMode
  }): Promise<
    | { available: false; reason?: 'network_exposure_failed'; guidance?: string }
    | {
        available: true
        pairingUrl: string
        webClientUrl: string | null
        endpoint: string
        deviceId: string
        expiresAt: number | null
      }
  > => ipcRenderer.invoke('mobile:getRuntimePairingUrl', args),

  listDevices: (): Promise<{
    devices: {
      deviceId: string
      name: string
      pairedAt: number
      lastSeenAt: number
      usesLegacyEncryption?: boolean
      olderPairingMethod?: true
      keyFingerprint?: string
    }[]
  }> => ipcRenderer.invoke('mobile:listDevices'),

  revokeDevice: (args: { deviceId: string }): Promise<{ revoked: boolean }> =>
    ipcRenderer.invoke('mobile:revokeDevice', args),

  listRuntimeAccessGrants: () => ipcRenderer.invoke('mobile:listRuntimeAccessGrants'),

  revokeRuntimeAccess: (args: { deviceId: string }): Promise<{ revoked: boolean }> =>
    ipcRenderer.invoke('mobile:revokeRuntimeAccess', args),

  setRuntimeAccess: (args: {
    deviceId: string
    access: RuntimeAccessMode
  }): Promise<{ updated: boolean }> => ipcRenderer.invoke('mobile:setRuntimeAccess', args),

  listDeviceApprovals: () => ipcRenderer.invoke('mobile:listDeviceApprovals'),

  decideDeviceApproval: (args: { code: string; decision: 'approve' | 'deny' }) =>
    ipcRenderer.invoke('mobile:decideDeviceApproval', args),

  getDeviceApprovalPolicy: () => ipcRenderer.invoke('mobile:getDeviceApprovalPolicy'),

  setDeviceApprovalPolicy: (policy: { requireApproval: boolean }) =>
    ipcRenderer.invoke('mobile:setDeviceApprovalPolicy', policy),

  getRelayStatus: (): Promise<MobileRelayStatusDetail> =>
    ipcRenderer.invoke('mobile:getRelayStatus'),

  onRelayStatusChanged: (callback: (detail: MobileRelayStatusDetail) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, detail: MobileRelayStatusDetail) =>
      callback(detail)
    ipcRenderer.on('mobile:relayStatusChanged', listener)
    return () => ipcRenderer.removeListener('mobile:relayStatusChanged', listener)
  },

  onDevicesChanged: (callback: () => void): (() => void) => {
    const listener = () => callback()
    ipcRenderer.on('mobile:devicesChanged', listener)
    return () => ipcRenderer.removeListener('mobile:devicesChanged', listener)
  },

  consumePendingUnpairedDeviceAuthFailure: (): Promise<boolean> =>
    ipcRenderer.invoke('mobile:consumePendingUnpairedDeviceAuthFailure'),

  onUnpairedDeviceAuthFailure: (callback: () => void): (() => void) => {
    const listener = () => callback()
    ipcRenderer.on('mobile:unpairedDeviceAuthFailure', listener)
    return () => ipcRenderer.removeListener('mobile:unpairedDeviceAuthFailure', listener)
  },

  consumePendingPairingNotifications: (): Promise<DesktopPairingNotification[]> =>
    ipcRenderer.invoke('mobile:consumePendingPairingNotifications'),

  onPairingNotification: (callback: () => void): (() => void) => {
    const listener = () => callback()
    ipcRenderer.on('mobile:pairingNotification', listener)
    return () => ipcRenderer.removeListener('mobile:pairingNotification', listener)
  }
} satisfies PreloadApi['mobile']
