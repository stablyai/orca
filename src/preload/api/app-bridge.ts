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
  BUN_AOT_RUNTIME_ACTIVE_ARGUMENT,
  BUN_AOT_RUNTIME_PROGRESS_CHANNEL,
  type BunAotRuntimeStatus
} from '../../shared/runtime/bun-aot-runtime-contract'
import { prepareAndInvokeAppRestart } from '../renderer/restart/renderer-restart-wiring'
import {
  awaitBeforeUnloadCheckpoint,
  invokeRendererRequestedReload,
  startupDiagnosticsEnabled
} from '../renderer/renderer-runtime'
import type { ChunkRecoveryRequester } from './app-api'
import type { PreloadApi } from '../api-types'

const recoveryRequests = new Map<string, () => boolean>()
ipcRenderer.on('app:confirmChunkRecovery', (_event, id: string) => {
  const canRecover = recoveryRequests.get(id)
  recoveryRequests.delete(id)
  ipcRenderer.send('app:chunkRecoveryConfirmed', id, canRecover?.() === true)
})

let chunkRecoveryHeld = false
function guardAutomaticQuit(event: Event): void {
  if (chunkRecoveryHeld) {
    event.preventDefault()
  }
}
ipcRenderer.on('app:automaticQuit', (_event, active: unknown) => {
  if (active === true) {
    window.addEventListener('beforeunload', guardAutomaticQuit)
  } else {
    window.removeEventListener('beforeunload', guardAutomaticQuit)
  }
})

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
  setChunkRecoveryHeld: (held: boolean): void => {
    chunkRecoveryHeld = held
    ipcRenderer.send('app:chunkRecoveryHeld', held)
  },
  restart: async (
    canRecover?: () => boolean,
    forwarded?: ChunkRecoveryRequester
  ): Promise<void> => {
    await prepareAndInvokeAppRestart(
      window,
      async () => {
        if (!canRecover) {
          return ipcRenderer.invoke('app:restart')
        }
        if (!canRecover() || (forwarded && !forwarded.id)) {
          throw new Error('Automatic chunk recovery withdrawn')
        }
        if (forwarded) {
          return ipcRenderer.invoke('app:restart', forwarded.id, forwarded.requesterId)
        }
        const id = crypto.randomUUID()
        recoveryRequests.set(id, canRecover)
        let handedOff = false
        try {
          const disposition = await ipcRenderer.invoke('app:restart', id)
          handedOff = disposition === 'handed-to-main-window'
          return disposition
        } finally {
          // A forwarded request stays revocable through the caller's navigation grace period.
          if (handedOff) {
            setTimeout(() => recoveryRequests.delete(id), 10_000)
          } else {
            recoveryRequests.delete(id)
          }
        }
      },
      awaitBeforeUnloadCheckpoint,
      (disposition) => disposition !== 'handed-to-main-window'
    )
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
  onRestartRequested: (
    callback: (chunkRecovery?: ChunkRecoveryRequester) => void
  ): (() => void) => {
    const listener = (_event: unknown, chunkRecovery?: ChunkRecoveryRequester): void =>
      callback(chunkRecovery)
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
