import { ipcRenderer } from 'electron'
import type { AppIdentity } from '../../shared/app-lifecycle/identity/app-identity'
import type { MacosUpgradeSupport } from '../../shared/updater/requirements/macos-upgrade-support'
import type { FloatingTerminalCwdRequest } from '../../shared/ui-chrome/ui-chrome-types'
import type { MacCapturedDigitRowChord } from '../../shared/keybindings/macos-symbolic-hotkeys'
import type { MarkdownDocument } from '../../shared/file-listing/file-document'
import type { WriteTerminalRenderDesyncEvidenceArgs } from '../../shared/terminal/diagnostics/terminal-render-desync-evidence'
import {
  KEYBOARD_LAYOUT_CHANGED_CHANNEL,
  MAC_SHORTCUT_LAYOUT_CHANNEL,
  type KeyboardLayoutChangeEvent
} from '../../shared/keybindings/keyboard-layout-events'
import {
  BUN_AOT_RUNTIME_PROGRESS_CHANNEL,
  type BunAotRuntimeStatus
} from '../../shared/runtime/bun-aot-runtime-contract'
import type { MacShortcutLayout } from '../../shared/keybindings/mac-shortcut-layout'
import { subscribeToMacShortcutLayout } from '../keyboard/mac-shortcut-layout-subscription'
import { prepareAndInvokeAppRestart } from '../renderer/restart/renderer-restart-wiring'
import {
  awaitBeforeUnloadCheckpoint,
  invokeRendererRequestedReload,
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
    ipcRenderer.on('app:profileStateSaveDelayChanged', listener)
    return () => ipcRenderer.removeListener('app:profileStateSaveDelayChanged', listener)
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
  getFeatureWallAssetBaseUrl: (): Promise<string> =>
    ipcRenderer.invoke('app:getFeatureWallAssetBaseUrl'),
  getLocalHostname: (): Promise<string> => ipcRenderer.invoke('app:getLocalHostname'),
  setWindowMaterialSuppressed: (suppressed: boolean): Promise<void> =>
    ipcRenderer.invoke('app:setWindowMaterialSuppressed', suppressed),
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
  bunAotRuntime: {
    getStatus: (): Promise<BunAotRuntimeStatus> =>
      ipcRenderer.invoke('app:bunAotRuntime:getStatus'),
    install: (): Promise<BunAotRuntimeStatus> => ipcRenderer.invoke('app:bunAotRuntime:install'),
    cancel: (): Promise<BunAotRuntimeStatus> => ipcRenderer.invoke('app:bunAotRuntime:cancel'),
    remove: (): Promise<BunAotRuntimeStatus> => ipcRenderer.invoke('app:bunAotRuntime:remove'),
    onProgress: (callback: (status: BunAotRuntimeStatus) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, status: BunAotRuntimeStatus): void =>
        callback(status)
      ipcRenderer.on(BUN_AOT_RUNTIME_PROGRESS_CHANNEL, listener)
      return () => ipcRenderer.removeListener(BUN_AOT_RUNTIME_PROGRESS_CHANNEL, listener)
    }
  },
  isInstalledBundleReplaced: (): Promise<boolean> =>
    ipcRenderer.invoke('app:isInstalledBundleReplaced'),
  onRestartRequested: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('app:restartRequested', listener)
    return () => ipcRenderer.removeListener('app:restartRequested', listener)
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
    ipcRenderer.on('app:structuredAgentSessionsHeldChanged', listener)
    return () => ipcRenderer.removeListener('app:structuredAgentSessionsHeldChanged', listener)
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
  requestMacShortcutLayout: () => ipcRenderer.send(MAC_SHORTCUT_LAYOUT_CHANNEL, 'refresh'),
  onKeyboardLayoutChanged: (callback: (event: KeyboardLayoutChangeEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, event: KeyboardLayoutChangeEvent): void =>
      callback(event)
    ipcRenderer.on(KEYBOARD_LAYOUT_CHANGED_CHANNEL, listener)
    return () => ipcRenderer.removeListener(KEYBOARD_LAYOUT_CHANGED_CHANNEL, listener)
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
