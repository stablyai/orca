import { isBackgroundLaunch } from '../../window/activation/foreground-activation-policy'
import { translateMain } from '../../i18n/main-i18n'
import { existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { win32 } from 'node:path'
import { app } from 'electron'
import { quoteWindowsArgument } from '@orca/process-host/windows-command-line'
import { getBundledLauncherPath } from '../../cli/packaged-assets/bundled-cli-launcher-path'
import { restartLocalTerminalsAfterElevation as restartTerminals } from './restart-local-terminals-after-elevation'
import { BACKGROUND_OPEN_ARG } from '../../../shared/app-lifecycle/launch/background-open-argv'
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

function administratorLauncher(): string {
  if (process.platform !== 'win32' || !app.isPackaged) {
    throw new Error('Administrator restart requires the installed Windows app.')
  }
  const cliLauncher = getBundledLauncherPath('win32', process.resourcesPath)
  const launcher =
    cliLauncher && win32.join(win32.dirname(cliLauncher), 'orca-administrator-restart.exe')
  if (!launcher) {
    throw new Error('The Windows administrator launcher is unavailable.')
  }
  return launcher
}

export async function prepareBackendAdministratorRestart(): Promise<Electron.RelaunchOptions> {
  const launcher = administratorLauncher()
  try {
    await access(launcher)
  } catch {
    throw new Error('The Windows administrator launcher is unavailable.')
  }
  return administratorRelaunchOptions(launcher)
}

export function prepareWindowsAdministratorRestart(): Electron.RelaunchOptions {
  const launcher = administratorLauncher()
  if (!existsSync(launcher)) {
    throw new Error('The Windows administrator launcher is unavailable.')
  }
  return administratorRelaunchOptions(launcher)
}

function administratorRelaunchOptions(launcher: string): Electron.RelaunchOptions {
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
  await restartTerminals(signal, confirmElevatedRestart)
}

export async function confirmElevatedRestart(signal?: AbortSignal): Promise<boolean> {
  if (process.platform !== 'win32' || isBackgroundLaunch() || signal?.aborted) {
    return false
  }
  const { showMessageBoxOnMainWindow } = await import('../main-window/main-window-actions')
  const { response } = await showMessageBoxOnMainWindow({
    signal,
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
