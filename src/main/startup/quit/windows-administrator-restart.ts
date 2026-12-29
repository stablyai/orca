import { isBackgroundLaunch } from '../../window/activation/foreground-activation-policy'
import { translateMain } from '../../i18n/main-i18n'
import { existsSync } from 'node:fs'
import { win32 } from 'node:path'
import { app } from 'electron'
import { quoteWindowsArgument } from '@orca/process-host/windows-command-line'
import { getBundledLauncherPath } from '../../cli/packaged-assets/bundled-cli-launcher-path'
import { getWindowsAdministratorStatus } from '../../windows/windows-administrator-status'
import { BACKGROUND_OPEN_ARG } from '../../../shared/app-lifecycle/launch/background-open-argv'
import { settledDaemonRestart } from '../../daemon/providers/lifecycle/daemon-restart-state'
import {
  getHostDaemonLaunchSignal,
  isHostShuttingDown,
  isHostStoppingOrShuttingDown,
  isHostUninstallFenced,
  pendingHostQuitVeto,
  pendingHostUninstallValidation
} from '../../host/host-shutdown-state'
import {
  clearElevatedTerminalRestart,
  hasPendingElevatedTerminalRestart,
  RESTART_LOCAL_TERMINALS_ARG
} from '../../windows/windows-terminal-restart-request'

export function getWindowsAdministratorRelaunchOptions(): Electron.RelaunchOptions | undefined {
  if (
    process.platform !== 'win32' ||
    !app.commandLine.hasSwitch(RESTART_LOCAL_TERMINALS_ARG.slice(2))
  ) {
    return undefined
  }
  // Electron's default relaunch retains native startup arguments after JS consumes the request.
  return { args: process.argv.slice(1).filter((arg) => arg !== RESTART_LOCAL_TERMINALS_ARG) }
}

export function prepareWindowsAdministratorRestart(): Electron.RelaunchOptions {
  if (process.platform !== 'win32' || !app.isPackaged) {
    throw new Error('Administrator restart requires the installed Windows app.')
  }
  const cliLauncher = getBundledLauncherPath('win32', process.resourcesPath)
  const launcher =
    cliLauncher && win32.join(win32.dirname(cliLauncher), 'orca-administrator-restart.exe')
  if (!launcher || !existsSync(launcher)) {
    throw new Error('The Windows administrator launcher is unavailable.')
  }
  // The user asked for this restart, so the elevated window comes forward even when `orca open` started this one.
  const args = process.argv
    .slice(1)
    .filter((arg) => arg !== RESTART_LOCAL_TERMINALS_ARG && arg !== BACKGROUND_OPEN_ARG)
  return {
    execPath: launcher,
    args: [
      '--orca-restart-as-administrator',
      process.execPath,
      [...args, RESTART_LOCAL_TERMINALS_ARG].map(quoteWindowsArgument).join(' '),
      args.map(quoteWindowsArgument).join(' ')
    ]
  }
}

export async function restartLocalTerminalsAfterElevation(signal: AbortSignal): Promise<void> {
  if (!hasPendingElevatedTerminalRestart()) {
    return
  }
  clearElevatedTerminalRestart()
  await attemptElevatedRestart(signal)
}

async function attemptElevatedRestart(signal: AbortSignal): Promise<void> {
  if (signal.aborted || isHostShuttingDown() || (await getWindowsAdministratorStatus()) !== true) {
    return
  }
  const { restartDaemon } = await import('../../daemon/providers/lifecycle/daemon-provider-restart')
  if (signal.aborted || deferElevatedRestart(signal)) {
    return
  }
  const launchSignal = getHostDaemonLaunchSignal()
  try {
    const result = await restartDaemon({ elevated: true })
    if (
      result.status !== 'confirmation-required' ||
      !result.adopted ||
      signal.aborted ||
      isBackgroundLaunch()
    ) {
      return
    }
    // A user decision can outlive the provider startup deadline.
    void confirmElevatedRestart()
      .then(async (confirmed) => {
        if (confirmed && !launchSignal.aborted && !isHostStoppingOrShuttingDown()) {
          await restartDaemon({
            elevated: true,
            confirmedDaemon: result.adopted,
            confirmedRelay: result.adoptedRelay
          })
        }
      })
      .catch((error) => console.warn('[daemon] Confirmed administrator restart failed:', error))
  } catch (error) {
    if (!deferElevatedRestart(signal, launchSignal)) {
      throw error
    }
  }
}

async function confirmElevatedRestart(): Promise<boolean> {
  const { showMessageBoxOnMainWindow } = await import('../main-window/main-window-actions')
  const { response } = await showMessageBoxOnMainWindow({
    type: 'warning',
    noLink: true,
    defaultId: 1,
    cancelId: 1,
    buttons: [
      translateMain('auto.components.shared.useDaemonActions.confirmRestart', 'Restart'),
      translateMain('auto.components.shared.useDaemonActions.01af244097', 'Cancel')
    ],
    message: translateMain(
      'components.shared.useDaemonActions.adoptedTitle',
      'Restart the running terminal service?'
    ),
    detail: translateMain(
      'components.shared.useDaemonActions.adoptedDescription',
      'Orca connected to an existing terminal service. Restarting it will end its terminals and agents, including those with no open tab. Unsaved work will be lost.'
    )
  })
  return response === 0
}

function deferElevatedRestart(signal: AbortSignal, launchSignal?: AbortSignal): boolean {
  if (signal.aborted || isHostShuttingDown()) {
    return true
  }
  // Manual restart may itself be waiting for provider installation. Never hold the initializer open.
  const pending =
    pendingHostQuitVeto() ?? pendingHostUninstallValidation() ?? settledDaemonRestart()
  if (!pending && isHostUninstallFenced()) {
    return true
  }
  if (!pending && !launchSignal?.aborted) {
    return false
  }
  void Promise.resolve(pending)
    .then(() => attemptElevatedRestart(signal))
    .catch((error) => console.warn('[daemon] Elevated terminal restart failed:', error))
  return true
}
