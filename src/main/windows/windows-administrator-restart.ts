import { existsSync } from 'node:fs'
import { win32 } from 'node:path'
import { app } from 'electron'
import { quoteWindowsArgument } from '@orca/process-host/windows-command-line'
import { getBundledLauncherPath } from '../cli/packaged-assets/bundled-cli-launcher-path'
import { getWindowsAdministratorStatus } from './windows-administrator-status'
import { BACKGROUND_OPEN_ARG } from '../../shared/app-lifecycle/launch/background-open-argv'
import {
  isDaemonRestartInFlight,
  settledDaemonRestart
} from '../daemon/providers/lifecycle/daemon-restart-state'
import { pendingHostQuitVeto } from '../startup/quit/host-shutdown-state'
import {
  hasPendingElevatedTerminalRestart,
  RESTART_LOCAL_TERMINALS_ARG
} from './windows-terminal-restart-request'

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
  if (
    !hasPendingElevatedTerminalRestart() ||
    signal.aborted ||
    (await getWindowsAdministratorStatus()) !== true
  ) {
    return
  }
  const { restartDaemon } = await import('../daemon/providers/lifecycle/daemon-provider-restart')
  if (signal.aborted || !hasPendingElevatedTerminalRestart() || retryAfterQuitVeto(signal)) {
    return
  }
  // Manual Restart may itself be waiting for this provider to commit after a quit veto.
  if (!isDaemonRestartInFlight()) {
    try {
      await restartDaemon()
    } catch (error) {
      if (!retryAfterQuitVeto(signal)) {
        throw error
      }
    }
  }
}

function retryAfterQuitVeto(signal: AbortSignal): boolean {
  const veto = pendingHostQuitVeto()
  if (!veto) {
    return false
  }
  // Provider installation already consumed the initializer. Do not hold quit open waiting for a veto.
  void veto
    .then(settledDaemonRestart)
    .then(() => restartLocalTerminalsAfterElevation(signal))
    .catch((error) => console.warn('[daemon] Elevated terminal restart failed:', error))
  return true
}
