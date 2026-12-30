import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { EmulatorBridge } from '../../emulator/emulator-bridge'
import type { EmulatorSessionInfo } from '../../emulator/emulator-types'
import type { RuntimeNotifier } from '../client/events/runtime-notifier-contract'
import type { EmulatorTabSplit } from '../../../shared/emulator/emulator-tab-contracts'
import type { EmulatorTabsHost } from './emulator-tabs'
import { getRuntimeDesktopSurface } from '../construction/runtime-desktop-surface'

export type EmulatorHostSettings = Pick<
  GlobalSettings,
  | 'mobileEmulatorEnabled'
  | 'mobileEmulatorDefaultDeviceUdid'
  | 'androidSdkPath'
  | 'mobileEmulatorOpeningMode'
  | 'mobileEmulatorRecentDevices'
  | 'mobileEmulatorAndroidGpu'
>

export type RuntimeEmulatorCommandHost = {
  getEmulatorBridge(): EmulatorBridge | null
  ensureEmulatorBridge?(): Promise<EmulatorBridge | null>
  resolveEmulatorWorkspaceId(selector: string): Promise<string>
  resolveEmulatorCleanupWorkspaceId(selector: string): Promise<string>
  getAuthoritativeWindowId(): number
  ownerWindowKeyForWorkspace?(worktreeId: string): string | null
  notifyEmulatorAutoAttach?(
    worktreeId: string,
    info: EmulatorSessionInfo,
    openTab?: boolean,
    split?: EmulatorTabSplit
  ): boolean
  notifyEmulatorPaneFocus?(worktreeId: string): boolean
  notifyEmulatorSessionEnded?(
    worktreeId: string,
    deviceUdid: string,
    deviceStopped: boolean
  ): boolean
  getEmulatorTabs?(): EmulatorTabsHost
  getSettings(): EmulatorHostSettings
  updateEmulatorSettings?(updates: Pick<GlobalSettings, 'mobileEmulatorRecentDevices'>): void
  /** Runs `cleanup` when that socket closes. */
  onConnectionClosed?(key: string, cleanup: () => void, connectionId: string): void
}

type EmulatorCommandHostDeps = {
  getEmulatorBridge: () => EmulatorBridge | null
  ensureEmulatorBridge: () => Promise<EmulatorBridge | null>
  resolveEmulatorWorkspaceId: (selector: string) => Promise<string>
  resolveEmulatorCleanupWorkspaceId: (selector: string) => Promise<string>
  getAuthoritativeWindowId: () => number
  ownerWindowKeyForWorkspace: (worktreeId: string) => string | null
  getNotifier: () => RuntimeNotifier | null
  getEmulatorTabs: () => EmulatorTabsHost
  onConnectionClosed?: (key: string, cleanup: () => void, connectionId: string) => void
  getStore: () => {
    getSettings: () => EmulatorHostSettings
    updateSettings?: (
      updates: Pick<GlobalSettings, 'mobileEmulatorRecentDevices'>,
      options: { notifyListeners: true }
    ) => void
  }
}

export function createRuntimeEmulatorCommandHost(
  deps: EmulatorCommandHostDeps
): RuntimeEmulatorCommandHost {
  return {
    getEmulatorBridge: deps.getEmulatorBridge,
    ensureEmulatorBridge: deps.ensureEmulatorBridge,
    resolveEmulatorWorkspaceId: deps.resolveEmulatorWorkspaceId,
    resolveEmulatorCleanupWorkspaceId: deps.resolveEmulatorCleanupWorkspaceId,
    getAuthoritativeWindowId: deps.getAuthoritativeWindowId,
    ownerWindowKeyForWorkspace: deps.ownerWindowKeyForWorkspace,
    getEmulatorTabs: deps.getEmulatorTabs,
    notifyEmulatorAutoAttach: (worktreeId, info, openTab, split) => {
      const notifier = deps.getNotifier()
      if (!notifier) {
        return false
      }
      notifier.emulatorAutoAttach(worktreeId, info, openTab, split)
      return true
    },
    ...(deps.onConnectionClosed ? { onConnectionClosed: deps.onConnectionClosed } : {}),
    notifyEmulatorPaneFocus: (worktreeId) => {
      const notifier = deps.getNotifier()
      if (!notifier) {
        return false
      }
      notifier.emulatorPaneFocus(worktreeId)
      return true
    },
    notifyEmulatorSessionEnded: (worktreeId, deviceUdid, deviceStopped) => {
      const notifier = deps.getNotifier()
      if (!notifier) {
        return false
      }
      notifier.emulatorSessionEnded(worktreeId, deviceUdid, deviceStopped)
      return true
    },
    getSettings: () => deps.getStore().getSettings(),
    updateEmulatorSettings: (updates) => {
      const store = deps.getStore()
      if (!store.updateSettings) {
        throw new Error('This host cannot save emulator preferences.')
      }
      store.updateSettings(updates, { notifyListeners: true })
    }
  }
}

/** Ignore unmount-triggered managed shutdowns from a window that no longer owns this workspace. */
export function isNonOwnerManagedEmulatorShutdown(
  host: Pick<RuntimeEmulatorCommandHost, 'ownerWindowKeyForWorkspace'>,
  worktreeId: string,
  callerWindowKey?: string
): boolean {
  if (!callerWindowKey) {
    return false
  }
  const ownerWindowKey = host.ownerWindowKeyForWorkspace?.(worktreeId)
  return Boolean(ownerWindowKey && ownerWindowKey !== callerWindowKey)
}

export function sendEmulatorRendererFallback(
  host: Pick<RuntimeEmulatorCommandHost, 'getAuthoritativeWindowId'>,
  channel: string,
  payload: unknown
): void {
  try {
    getRuntimeDesktopSurface().sendToWindow(host.getAuthoritativeWindowId(), channel, payload)
  } catch {}
}
