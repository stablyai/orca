import { ipcRenderer } from 'electron'
import { subscribeToIpc } from './subscribe-to-ipc'
import type { AppIdentity } from '../../shared/app-lifecycle/identity/app-identity'
import type { MacosUpgradeSupport } from '../../shared/updater/requirements/macos-upgrade-support'
import type { FloatingTerminalCwdRequest } from '../../shared/ui-chrome/ui-chrome-types'
import type { MacCapturedDigitRowChord } from '../../shared/keybindings/macos-symbolic-hotkeys'
import type { MarkdownDocument } from '../../shared/file-listing/file-document'
import type { WriteTerminalRenderDesyncEvidenceArgs } from '../../shared/terminal/diagnostics/terminal-render-desync-evidence'
import {
  KEYBOARD_LAYOUT_CHANGED_CHANNEL,
  type KeyboardLayoutChangeEvent
} from '../../shared/keybindings/keyboard-layout-events'
import {
  DESKTOP_CORE_OWNER_GET_STATUS_CHANNEL,
  DESKTOP_CORE_OWNER_SET_ENABLED_CHANNEL,
  type DesktopCoreOwnerStatus
} from '../../shared/backend/desktop-core-owner-contract'
import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND } from '#shared/backend/desktop-core-owner-switch'
import {
  BUN_AOT_RUNTIME_ACTIVE_ARGUMENT,
  BUN_AOT_RUNTIME_PROGRESS_CHANNEL,
  type BunAotRuntimeStatus
} from '../../shared/runtime/bun-aot-runtime-contract'
import type { MacShortcutLayout } from '#shared/keybindings/mac-shortcut-layout'
import { subscribeToMacShortcutLayout } from '../keyboard/mac-shortcut-layout-subscription'
import { prepareAndInvokeAppRestart } from '../renderer/restart/renderer-restart-wiring'
import {
  awaitBeforeUnloadCheckpoint,
  invokeRendererRequestedReload,
  onAutomaticUnload,
  startupDiagnosticsEnabled
} from '../renderer/renderer-runtime'
import type { PreloadApi } from '../api-types'

export const appApi = {
  getSystemLanguageDetection: (browserPreferences?: readonly string[]) =>
    ipcRenderer.invoke('app:getSystemLanguageDetection', browserPreferences),
  isProfileStateSaveDelayed: (): Promise<boolean> =>
    ipcRenderer.invoke('app:isProfileStateSaveDelayed'),
  onProfileStateSaveDelayChanged: (callback: (delayed: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, delayed: boolean): void =>
      callback(delayed === true)
    return subscribeToIpc('app:profileStateSaveDelayChanged', listener)
  },
  getIdentity: (): Promise<AppIdentity> => ipcRenderer.invoke('app:getIdentity'),
  getWindowsAdministratorStatus: (): Promise<boolean | null> =>
    ipcRenderer.invoke('app:getWindowsAdministratorStatus'),
  getMacosUpgradeSupport: (minimumMacosVersion: string): Promise<MacosUpgradeSupport> =>
    ipcRenderer.invoke('app:getMacosUpgradeSupport', minimumMacosVersion),
  restartAsAdministrator: (): Promise<void> =>
    prepareAndInvokeAppRestart(
      window,
      () => ipcRenderer.invoke('app:restartAsAdministrator'),
      awaitBeforeUnloadCheckpoint
    ),
  getLocalHostname: (): Promise<string> => ipcRenderer.invoke('app:getLocalHostname'),
  setWindowMaterialSuppressed: (suppressed: boolean): Promise<void> =>
    ipcRenderer.invoke('app:setWindowMaterialSuppressed', suppressed),
  startNativeFileDrag: (paths: readonly string[]): Promise<void> =>
    ipcRenderer.invoke('app:startNativeFileDrag', paths),
  relaunch: (): Promise<void> =>
    prepareAndInvokeAppRestart(
      window,
      () => ipcRenderer.invoke('app:relaunch'),
      awaitBeforeUnloadCheckpoint
    ),
  restart: (): Promise<void> =>
    prepareAndInvokeAppRestart(
      window,
      () => ipcRenderer.invoke('app:restart'),
      awaitBeforeUnloadCheckpoint
    ),
  desktopCoreOwner: {
    activeInSession: ORCA_DESKTOP_CORE_OWNER_IS_BACKEND,
    getStatus: (): Promise<DesktopCoreOwnerStatus> =>
      ipcRenderer.invoke(DESKTOP_CORE_OWNER_GET_STATUS_CHANNEL),
    setEnabled: (enabled: boolean): Promise<DesktopCoreOwnerStatus> =>
      ipcRenderer.invoke(DESKTOP_CORE_OWNER_SET_ENABLED_CHANNEL, enabled)
  },
  bunAotRuntime: {
    activeInSession: process.argv.includes(BUN_AOT_RUNTIME_ACTIVE_ARGUMENT),
    getStatus: (): Promise<BunAotRuntimeStatus> =>
      ipcRenderer.invoke('app:bunAotRuntime:getStatus'),
    install: (): Promise<BunAotRuntimeStatus> => ipcRenderer.invoke('app:bunAotRuntime:install'),
    cancel: (): Promise<BunAotRuntimeStatus> => ipcRenderer.invoke('app:bunAotRuntime:cancel'),
    remove: (): Promise<BunAotRuntimeStatus> => ipcRenderer.invoke('app:bunAotRuntime:remove'),
    onProgress: (callback: (status: BunAotRuntimeStatus) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, status: BunAotRuntimeStatus): void =>
        callback(status)
      return subscribeToIpc(BUN_AOT_RUNTIME_PROGRESS_CHANNEL, listener)
    }
  },
  isInstalledBundleReplaced: (): Promise<boolean> =>
    ipcRenderer.invoke('app:isInstalledBundleReplaced'),
  onRestartRequested: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    return subscribeToIpc('app:restartRequested', listener)
  },
  quit: (): Promise<void> => ipcRenderer.invoke('app:quit'),
  reload: (): Promise<void> => invokeRendererRequestedReload(),
  stageBeforeUnloadSync: (args: Parameters<PreloadApi['app']['stageBeforeUnloadSync']>[0]) => {
    const result: { ok?: unknown; error?: unknown } | null | undefined = ipcRenderer.sendSync(
      'app:stage-before-unload-sync',
      args
    )
    if (result?.ok !== true) {
      const reason = typeof result?.error === 'string' ? `: ${result.error}` : '.'
      throw new Error(`Failed to stage renderer state before unload${reason}`)
    }
  },
  awaitBeforeUnloadCheckpoint: () => awaitBeforeUnloadCheckpoint(),
  onAutomaticUnload,
  awaitFirstWindowStartupServices: (): Promise<void> =>
    ipcRenderer.invoke('app:awaitFirstWindowStartupServices'),
  awaitGitEnvironmentStartupBarrier: (): Promise<void> =>
    ipcRenderer.invoke('app:awaitGitEnvironmentStartupBarrier'),
  prepareTerminalStartupRestoration: (): Promise<void> =>
    ipcRenderer.invoke('app:prepareTerminalStartupRestoration'),
  holdsStructuredAgentSessions: (): Promise<boolean> =>
    ipcRenderer.invoke('app:holdsStructuredAgentSessions'),
  onStructuredAgentSessionsHeldChanged: (callback: (held: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, held: boolean): void =>
      callback(held === true)
    return subscribeToIpc('app:structuredAgentSessionsHeldChanged', listener)
  },
  recoverLegacyWorkerTerminalsForRendererStartup: (options?: {
    afterReconnect?: boolean
  }): Promise<void> =>
    ipcRenderer.invoke('app:recoverLegacyWorkerTerminalsForRendererStartup', options),
  startupDiagnostic: (event: string, details?: Record<string, unknown>): Promise<void> =>
    startupDiagnosticsEnabled
      ? ipcRenderer.invoke('app:startupDiagnostic', event, details)
      : Promise.resolve(),
  getKeyboardInputSourceId: (): Promise<string | null> =>
    ipcRenderer.invoke('app:getKeyboardInputSourceId'),
  getMacCapturedDigitRowChords: (): Promise<MacCapturedDigitRowChord[]> =>
    ipcRenderer.invoke('app:getMacCapturedDigitRowChords'),
  getKeyboardLayoutSnapshot: () => ipcRenderer.invoke('app:getKeyboardLayoutSnapshot'),
  onMacShortcutLayout: (callback: (layout: MacShortcutLayout) => void) =>
    subscribeToMacShortcutLayout(ipcRenderer, callback),
  onKeyboardLayoutChanged: (callback: (event: KeyboardLayoutChangeEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, event: KeyboardLayoutChangeEvent): void =>
      callback(event)
    return subscribeToIpc(KEYBOARD_LAYOUT_CHANGED_CHANNEL, listener)
  },
  setUnreadDockBadgeCount: (count: number): Promise<void> =>
    ipcRenderer.invoke('app:setUnreadDockBadgeCount', count),
  getFloatingTerminalCwd: (args?: FloatingTerminalCwdRequest): Promise<string> =>
    ipcRenderer.invoke('app:getFloatingTerminalCwd', args),
  getFloatingMarkdownDirectory: (): Promise<string> =>
    ipcRenderer.invoke('app:getFloatingMarkdownDirectory'),
  pickFloatingMarkdownDocument: (): Promise<MarkdownDocument | null> =>
    ipcRenderer.invoke('app:pickFloatingMarkdownDocument'),
  pickFloatingWorkspaceDirectory: (): Promise<string | null> =>
    ipcRenderer.invoke('app:pickFloatingWorkspaceDirectory'),
  writeTerminalRenderDesyncEvidence: (args: WriteTerminalRenderDesyncEvidenceArgs) =>
    ipcRenderer.invoke('terminal:writeRenderDesyncEvidence', args)
} satisfies PreloadApi['app']
