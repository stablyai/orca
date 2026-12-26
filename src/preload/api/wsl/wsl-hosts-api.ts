// Available only on Windows desktops or e2e fakes with the internal gate enabled.
import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import {
  WSL_HOST_ADD_PROGRESS_CHANNEL,
  WSL_HOST_CAPABILITY_CHANNEL,
  WSL_HOST_STATUS_CHANNEL,
  type WslHostAddProgress,
  type WslHostAddResult,
  type WslHostConnectIntent,
  type WslHostPastLiveTerminals,
  type WslHostCapability,
  type WslHostDistro,
  type WslHostServerStop,
  type WslHostStatus
} from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { isWslHostsServingForWindow } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-internal-gate'

export type WslHostsPreloadApi = {
  getCapability: () => Promise<WslHostCapability>
  /** Main's capability changed mid-run (a block learned this run stops new work). */
  onCapabilityChanged: (callback: (capability: WslHostCapability) => void) => () => void
  listDistros: () => Promise<WslHostDistro[]>
  add: (args: {
    distro: string
    startIfStopped?: boolean
    setAsideLeftovers?: boolean
  }) => Promise<WslHostAddResult>
  /** What an in-flight Add waits for; absent in older preloads. */
  onAddProgress?: (callback: (progress: WslHostAddProgress) => void) => () => void
  remove: (args: { environmentId: string }) => Promise<WslHostServerStop>
  /** Without an intent this is a plain connect, which skips builds a host refused or rolled back.
   *  `withdrawPendingRemoval: false` refuses a host whose Remove is pending instead of keeping it. */
  connect: (args: {
    environmentId: string
    intent?: WslHostConnectIntent
    pastLiveTerminals?: WslHostPastLiveTerminals
    withdrawPendingRemoval?: boolean
    /** The user's own click: may pair with a distro the registry shows replaced. */
    acceptReplacedDistro?: boolean
    /** The user's own click: set the last server's leftover files aside once it is proven gone. */
    setAsideLeftovers?: boolean
  }) => Promise<void>
  getStatuses: () => Promise<WslHostStatus[]>
  onStatusChanged: (callback: (status: WslHostStatus) => void) => () => void
  /** The WSL hosts an open project or terminal needs; only these may boot a stopped distro. */
  setVisibleWork: (args: { environmentIds: string[] }) => Promise<void>
  /** A workspace on this host became active; one Orca opened itself (`automatic`) wakes no idle-stopped host. */
  focusHost: (args: { environmentId: string | null; automatic?: boolean }) => Promise<void>
  /** Each host's "Connect on launch" switch (#49559); absent in older preloads. */
  getConnectOnLaunch?: () => Promise<Record<string, boolean>>
  setConnectOnLaunch?: (args: { environmentId: string; enabled: boolean }) => Promise<void>
}

const wslHostsApi: WslHostsPreloadApi = {
  getCapability: () => ipcRenderer.invoke('wslHosts:getCapability'),
  onCapabilityChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, capability: WslHostCapability): void =>
      callback(capability)
    return subscribeToIpc(WSL_HOST_CAPABILITY_CHANNEL, listener)
  },
  listDistros: () => ipcRenderer.invoke('wslHosts:listDistros'),
  add: (args) => ipcRenderer.invoke('wslHosts:add', args),
  onAddProgress: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: WslHostAddProgress): void =>
      callback(progress)
    return subscribeToIpc(WSL_HOST_ADD_PROGRESS_CHANNEL, listener)
  },
  remove: (args) => ipcRenderer.invoke('wslHosts:remove', args),
  connect: (args) => ipcRenderer.invoke('wslHosts:connect', args),
  getStatuses: () => ipcRenderer.invoke('wslHosts:getStatuses'),
  onStatusChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, status: WslHostStatus): void =>
      callback(status)
    return subscribeToIpc(WSL_HOST_STATUS_CHANNEL, listener)
  },
  setVisibleWork: (args) => ipcRenderer.invoke('wslHosts:setVisibleWork', args),
  focusHost: (args) => ipcRenderer.invoke('wslHosts:focusHost', args),
  getConnectOnLaunch: () => ipcRenderer.invoke('wslHosts:getConnectOnLaunch'),
  setConnectOnLaunch: (args) => ipcRenderer.invoke('wslHosts:setConnectOnLaunch', args)
}

/** Undefined hides every WSL host surface in the renderer; main refuses the calls regardless. */
export function getWslHostsApi(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
  argv: readonly string[] = process.argv
): WslHostsPreloadApi | undefined {
  // Main stamps this window's argv for serve-only and for a remote policy block.
  if (!isWslHostsServingForWindow(env, argv)) {
    return undefined
  }
  // The fake is only honored in `--mode e2e` builds, matching main.
  const e2eFake = import.meta.env.MODE === 'e2e' && Boolean(env.ORCA_E2E_FAKE_WSL_HOSTS)
  return platform === 'win32' || e2eFake ? wslHostsApi : undefined
}
