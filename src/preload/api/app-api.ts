import type { UiLanguageDetection } from '../../shared/i18n/ui-locale'
import type { WindowMaterial } from '../../shared/app-lifecycle/windows/window-material'
import type { HourCycle } from '#shared/i18n/system-hour-cycle'
import type { AppIdentity } from '../../shared/app-lifecycle/identity/app-identity'
import type { MacosUpgradeSupport } from '../../shared/updater/requirements/macos-upgrade-support'
import type { E2EConfig } from '../../shared/app-lifecycle/launch/e2e-config'
import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type {
  WriteTerminalRenderDesyncEvidenceArgs,
  WriteTerminalRenderDesyncEvidenceResult
} from '../../shared/terminal/diagnostics/terminal-render-desync-evidence'
import type { MacCapturedDigitRowChord } from '../../shared/keybindings/macos-symbolic-hotkeys'
import type { MarkdownDocument } from '../../shared/file-listing/file-document'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import type { FloatingTerminalCwdRequest } from '../../shared/ui-chrome/ui-chrome-types'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import type { KeyboardLayoutSnapshot } from '../../shared/keybindings/keyboard-layout-snapshot'
import type { KeyboardLayoutChangeEvent } from '../../shared/keybindings/keyboard-layout-events'
import type { MacShortcutLayout } from '#shared/keybindings/mac-shortcut-layout'
import type { DesktopCoreOwnerStatus } from '../../shared/backend/desktop-core-owner-contract'
import type { BunAotRuntimeStatus } from '../../shared/runtime/bun-aot-runtime-contract'

export type AppApi = {
  getSystemLanguageDetection?: (
    browserPreferences?: readonly string[]
  ) => Promise<UiLanguageDetection | null>
  isProfileStateSaveDelayed: () => Promise<boolean>
  onProfileStateSaveDelayChanged: (callback: (delayed: boolean) => void) => () => void
  getIdentity: () => Promise<AppIdentity>
  /** Local Windows desktop elevation; null when unavailable. Does not describe remote hosts. */
  getWindowsAdministratorStatus: () => Promise<boolean | null>
  /** Local Mac only; optional for older clients. */
  getMacosUpgradeSupport?: (minimumMacosVersion: string) => Promise<MacosUpgradeSupport>
  /** Restarts the installed Windows desktop with administrator approval and replaces its local terminal host. */
  restartAsAdministrator: () => Promise<void>
  /** Append filenames to this base: Vite /@fs in dev, file:// resources when packaged. */
  /** Read per call: the OS may rename this machine while Orca runs. Empty in the web client. */
  getLocalHostname: () => Promise<string>
  /** Drops macOS vibrancy while an opaque theme image covers it; no-op otherwise. */
  setWindowMaterialSuppressed: (suppressed: boolean) => Promise<void>
  /** Replaces an in-page drag with an OS drag of files on this computer. */
  startNativeFileDrag: (paths: readonly string[]) => Promise<void>
  /** Uses app.exit(0), bypassing normal quit handling. */
  relaunch: () => Promise<void>
  /** Uses normal quit handling so daemon terminals survive for reattachment. */
  restart: () => Promise<void>
  /** Experimental desktop core process owner switch (desktop only; optional for web clients). */
  desktopCoreOwner?: {
    /** True when this desktop session booted with the backend owning the core. */
    activeInSession?: boolean
    getStatus: () => Promise<DesktopCoreOwnerStatus>
    setEnabled: (enabled: boolean) => Promise<DesktopCoreOwnerStatus>
  }
  /** On-demand Bun AOT helper runtime manager (desktop only; optional for web clients). */
  bunAotRuntime?: {
    /** True when this desktop session booted with the Bun AOT helper runtime active. */
    activeInSession?: boolean
    getStatus: () => Promise<BunAotRuntimeStatus>
    install: () => Promise<BunAotRuntimeStatus>
    cancel: () => Promise<BunAotRuntimeStatus>
    remove: () => Promise<BunAotRuntimeStatus>
    onProgress: (callback: (status: BunAotRuntimeStatus) => void) => () => void
  }
  /** Whether the installed app bundle differs from the one this process launched from. */
  isInstalledBundleReplaced: () => Promise<boolean>
  /** Main window only: a space or pop-out window asked to restart. */
  onRestartRequested: (callback: () => void) => () => void
  /** Ordinary user quit, like the app menu Quit; close guards may cancel it. */
  quit: () => Promise<void>
  /** Main classifies teardown before Electron emits process-gone events. */
  reload: () => Promise<void>
  stageBeforeUnloadSync: (args: {
    sessions: { state: WorkspaceSessionState; hostId?: ExecutionHostId }[]
    ui: Partial<PersistedUIState>
  }) => void
  /** Waits for durable persistence; rejection lets reload/restart abort without losing state. */
  awaitBeforeUnloadCheckpoint: () => Promise<void>
  /** Awaited before an automatic reload or update install; resolving false stops it. */
  onAutomaticUnload: (save: () => Promise<boolean>) => () => void
  /** Waits for daemon PTY and hook startup to succeed or fail open. */
  awaitFirstWindowStartupServices: () => Promise<void>
  /** Waits for shell PATH and managed WSL CLI registration, independently of PTY startup. */
  awaitGitEnvironmentStartupBarrier: () => Promise<void>
  /** Restore durable PTY ownership before renderer adoption. */
  prepareTerminalStartupRestoration: () => Promise<void>
  /** Whether this machine's runtime holds a structured chat, saved or live. */
  holdsStructuredAgentSessions: () => Promise<boolean>
  onStructuredAgentSessionsHeldChanged: (callback: (held: boolean) => void) => () => void
  recoverLegacyWorkerTerminalsForRendererStartup: (options?: {
    afterReconnect?: boolean
  }) => Promise<void>
  /** Enabled only by ORCA_STARTUP_DIAGNOSTICS. */
  startupDiagnostic: (event: string, details?: Record<string, unknown>) => Promise<void>
  /** macOS input mode or non-IME layout ID; null off macOS or if the defaults read fails. */
  getKeyboardInputSourceId: () => Promise<string | null>
  /** Physical Mission Control chords before layout resolution. */
  getMacCapturedDigitRowChords: () => Promise<MacCapturedDigitRowChord[]>
  /** Active macOS layout characters without Option, or null off macOS or when the native probe fails. */
  getKeyboardLayoutSnapshot: () => Promise<KeyboardLayoutSnapshot | null>
  /** Delivers the layout main matches Option shortcuts with, now and after each change. */
  onMacShortcutLayout?: (callback: (layout: MacShortcutLayout) => void) => () => void
  /** Subscribes to active macOS input-source changes. No-op in the browser fallback. */
  onKeyboardLayoutChanged: (callback: (event: KeyboardLayoutChangeEvent) => void) => () => void
  /** No-op on Windows/Linux. */
  setUnreadDockBadgeCount: (count: number) => Promise<void>
  getFloatingTerminalCwd: (args?: FloatingTerminalCwdRequest) => Promise<string>
  /** App-owned directory for auto-created Floating Workspace notes. */
  getFloatingMarkdownDirectory: () => Promise<string>
  /** Picks a Floating Workspace document and authorizes editor reads/writes. */
  pickFloatingMarkdownDocument: () => Promise<MarkdownDocument | null>
  /** Picks a directory and authorizes Floating Workspace markdown creation. */
  pickFloatingWorkspaceDirectory: () => Promise<string | null>
  /** Persists flag-gated terminal render evidence under app-owned userData. */
  writeTerminalRenderDesyncEvidence: (
    args: WriteTerminalRenderDesyncEvidenceArgs
  ) => Promise<WriteTerminalRenderDesyncEvidenceResult>
}

export type PlatformApi = {
  get: () => {
    platform: NodeJS.Platform
    osRelease: string
    arch: string
    /** Login shell or ComSpec when available. */
    shell: string
    displayServer: 'wayland' | 'x11' | null
    /** Material this window was created with; secondary windows and the web client are 'off'. */
    windowMaterial: WindowMaterial
    /** The desktop's own clock choice; unset on Linux, in the web client, and when none was made. */
    hourCycle?: HourCycle
  }
}

export type E2EApi = {
  getConfig: () => E2EConfig
  menuBar: (command: {
    operation: 'inspect' | 'invoke' | 'tracking'
    action?: string
  }) => Promise<unknown>
}
