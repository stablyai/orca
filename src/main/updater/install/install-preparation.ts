import type { UpdateBlockers } from '#shared/backend/backend-desktop-core-contract'
import { updaterCodedMessage } from '#shared/updater/updater-failure-copy'
import { hasAutomaticInstallBlockingWork } from '../lifecycle/automatic-install-blocking-work'
import type { TeamUpdateRules } from '../lifecycle/team-update-rules'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import type { UpdaterSettings } from '../lifecycle/updater-settings'
import {
  PRE_QUIT_CLEANUP_TIMEOUT_MS,
  REQUIRED_PRE_QUIT_CLEANUP_TIMEOUT_MS,
  type PreQuitCleanupFailureMode,
  type UpdateInstallTrigger
} from '../lifecycle/updater-state'
import { chatMoveInstallHeld } from '../lifecycle/chat-move-install-hold'
import { wslMoveInstallHold } from '../lifecycle/updater-wsl-move-install-hold'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import { prepareRendererForUpdate } from '../../window/renderer-relays/native-unload-coordinator'
import type { InstallHandoff } from './install-handoff'
import type { RequiredTeamRestart } from './required-team-restart'
import { isWindowsProtectedInstallDirectory } from './windows-protected-install-dir'

export type InstallBlockers = Pick<UpdateBlockers, 'runningWork' | 'chatMove' | 'wslMove'>
export type BackendInstallCheck = {
  read(): Promise<InstallBlockers>
  assertConnected(): void
}

/** What must hold, and be saved, before a restart may reach the native installer. */
export class InstallPreparation {
  createBackendCheck?: () => BackendInstallCheck
  private beforeQuit: (() => void | Promise<void>) | null = null
  private beforeQuitFailure: PreQuitCleanupFailureMode = 'continue'
  private lastDeferredVersion = {
    download: null as string | null,
    install: null as string | null
  }

  constructor(
    private readonly updater: {
      settings: UpdaterSettings
      status: UpdateStatusPublisher
      teamRules: TeamUpdateRules
      handoff: InstallHandoff
      requiredRestart: RequiredTeamRestart
      onAutomaticInstallHeld?: (version: string) => void
      onAutomaticInstallCancelled?: (version: string) => void
    }
  ) {}

  connect(options: {
    createBackendCheck?: () => BackendInstallCheck
    onBeforeQuit?: () => void | Promise<void>
    onBeforeQuitFailure?: PreQuitCleanupFailureMode
  }): void {
    this.createBackendCheck = options.createBackendCheck
    this.beforeQuit = options.onBeforeQuit ?? null
    this.beforeQuitFailure = options.onBeforeQuitFailure ?? 'continue'
    this.lastDeferredVersion = { download: null, install: null }
  }

  deferUnsupervisedServe(phase: 'download' | 'install', version: string): boolean {
    const { settings, status } = this.updater
    if (settings.installMode !== 'unsupported-headless-serve') {
      return false
    }
    const diagnosticVersion = version || 'unknown'
    if (this.lastDeferredVersion[phase] !== diagnosticVersion) {
      this.lastDeferredVersion[phase] = diagnosticVersion
      recordUpdaterLifecycle(
        'headless_serve_install_deferred',
        { phase, version: version || null },
        {
          level: 'warn',
          message: 'Update install deferred while hosting orca serve'
        }
      )
    }
    status.sendError(updaterCodedMessage('serveNotSupervised'), true)
    return true
  }

  canProceed(version: string, trigger: UpdateInstallTrigger, backend?: InstallBlockers): boolean {
    const { settings, status, teamRules, handoff, requiredRestart } = this.updater
    if (teamRules.hold(version) || (trigger === 'team-policy' && !teamRules.requires(version))) {
      handoff.reset()
      status.notifyWindow('updater:quitAndInstallAborted')
      return false
    }
    const automatic = trigger === 'automatic'
    if (
      automatic &&
      (!settings.isAutoRestartWhenIdleEnabled() ||
        (process.platform === 'win32' && isWindowsProtectedInstallDirectory(process.execPath)))
    ) {
      this.cancelAutomaticInstall(version)
      return false
    }

    const afterDownload = trigger === 'after-download'
    const wslHold = wslMoveInstallHold(backend?.wslMove)
    if (
      !wslHold &&
      !chatMoveInstallHeld() &&
      !backend?.chatMove &&
      !((automatic || afterDownload) && (backend?.runningWork || hasAutomaticInstallBlockingWork()))
    ) {
      return true
    }

    handoff.reset()
    status.notifyWindow('updater:quitAndInstallAborted')
    if (wslHold) {
      recordUpdaterLifecycle(wslHold.lifecycleEvent, { version: version || null })
      if (!automatic) {
        requiredRestart.sendInstallFailure({
          state: 'error',
          version,
          retryAction: 'install',
          message: wslHold.message
        })
        return false
      }
    }
    if (automatic) {
      this.holdAutomaticInstall(version)
    } else {
      // Live sessions deliberately hold the restart; a clicked update then waits for Restart to Update.
      status.send(
        { state: 'downloaded', version, ...(afterDownload ? {} : { automaticInstallHeld: true }) },
        { force: true }
      )
    }
    return false
  }

  holdAutomaticInstall(version: string): void {
    const { settings, status } = this.updater
    if (!settings.isAutoRestartWhenIdleEnabled()) {
      status.send({ state: 'downloaded', version }, { force: true })
      return
    }
    status.send({ state: 'downloaded', version, automaticInstallHeld: true }, { force: true })
    this.updater.onAutomaticInstallHeld?.(version)
  }

  cancelAutomaticInstall(version: string): void {
    const { status, handoff } = this.updater
    handoff.reset()
    status.send({ state: 'downloaded', version }, { force: true })
  }

  resumeAutomaticInstallIfEnabled(version: string): void {
    this.updater.onAutomaticInstallCancelled?.(version)
  }

  async prepareRenderer(version: string): Promise<boolean> {
    const { status, handoff, requiredRestart } = this.updater
    const window = status.getMainWindow()
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
      const cancelPreparation = await prepareRendererForUpdate(window.webContents)
      handoff.holdRendererPreparation(cancelPreparation)
      if (!cancelPreparation) {
        handoff.reset()
        requiredRestart.sendInstallFailure({
          state: 'error',
          version,
          retryAction: 'install',
          ...(status.installsOnNormalQuit(version) ? { installOnQuit: true } : {}),
          ...updaterCodedMessage('automaticInstallCheckpointFailed')
        })
        return false
      }
    }
    return true
  }

  /** Saves what was typed while the restart waited. The restart goes ahead even if this fails. */
  async renewRenderer(): Promise<void> {
    const { status, handoff } = this.updater
    const window = status.getMainWindow()
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
      return
    }
    const release = await prepareRendererForUpdate(window.webContents, 'renewal')
    if (handoff.isInProgress) {
      handoff.holdRendererPreparation(release)
    } else {
      release?.()
    }
  }

  async runBeforeQuitCleanup(): Promise<void> {
    if (!this.beforeQuit) {
      return
    }

    const timeoutMs =
      this.beforeQuitFailure === 'abort'
        ? REQUIRED_PRE_QUIT_CLEANUP_TIMEOUT_MS
        : PRE_QUIT_CLEANUP_TIMEOUT_MS
    let timeout: ReturnType<typeof setTimeout> | null = null
    const cleanup = Promise.resolve()
      .then(() => this.beforeQuit?.())
      .catch((error) => {
        recordUpdaterLifecycle(
          'pre_quit_cleanup_failed',
          { errorType: error instanceof Error ? error.name : typeof error },
          {
            level: 'warn',
            message:
              this.beforeQuitFailure === 'abort'
                ? 'Pre-quit cleanup failed; aborting update install'
                : 'Pre-quit cleanup failed; continuing update install'
          }
        )
        if (this.beforeQuitFailure === 'abort') {
          throw error
        }
      })
    const timeoutResult = new Promise<'timeout'>((resolve) => {
      timeout = setTimeout(() => resolve('timeout'), timeoutMs)
    })

    try {
      const result = await Promise.race([cleanup.then(() => 'done' as const), timeoutResult])
      if (result === 'timeout') {
        recordUpdaterLifecycle(
          'pre_quit_cleanup_timeout',
          { timeoutMs },
          {
            level: 'warn',
            message:
              this.beforeQuitFailure === 'abort'
                ? `Pre-quit cleanup exceeded ${timeoutMs}ms; aborting update install`
                : `Pre-quit cleanup exceeded ${timeoutMs}ms; continuing update install`
          }
        )
        if (this.beforeQuitFailure === 'abort') {
          throw new Error(`Pre-quit cleanup exceeded ${timeoutMs}ms before update install`)
        }
      }
    } finally {
      if (timeout) {
        clearTimeout(timeout)
      }
    }
  }
}
