import {
  quoteCmdDoubleQuoted,
  quotePosixShell,
  quotePosixShellUnlessPlainNoAt
} from '../../shell/launch/shell-argument-quoting'
import { isWindowsAbsolutePathLike } from '../../file-access/cross-platform-path'
import { parseWslUncPath } from '../../file-access/wsl-paths'
import type { GlobalSettings } from '../../settings/global-settings-types'
import {
  buildWindowsCmdRunnerDelayedLaunchCommand,
  windowsRunnerPathNeedsCmdGuard
} from '../../shell/launch/windows-cmd-runner-delayed-launch'

export type SetupAutoCloseSettings = {
  /** Closes the dedicated Setup tab when the setup script exits 0; a failure stays open. Unset means off. */
  closeSetupTabOnSuccess?: boolean
}

export type SetupRunnerCommandPlatform = 'windows' | 'posix'
export type SetupRunnerShellFamily = 'posix' | 'cmd'
export type SetupRunnerCommandShell = 'posix' | 'windows'
export type SetupRunnerShell = {
  family: SetupRunnerShellFamily
  executable?: string
}

export type SetupRunnerCommandResolution = {
  command: string
  runnerScriptPathForShell: string
  shell: SetupRunnerCommandShell
}

/** Batch prelude that restores caller MSYS path-conversion vars overridden for Git Bash cmd.exe launch (#14233). */
export const WINDOWS_RUNNER_MSYS_PATHCONV_RESTORE =
  'if not defined ORCA_MSYS_RESTORE goto :orca_msys_restored\r\n' +
  'set "MSYS_NO_PATHCONV=%ORCA_ORIG_MSYS_NO_PATHCONV%"\r\n' +
  'set "MSYS2_ARG_CONV_EXCL=%ORCA_ORIG_MSYS2_ARG_CONV_EXCL%"\r\n' +
  'set "ORCA_MSYS_RESTORE="\r\n' +
  'set "ORCA_ORIG_MSYS_NO_PATHCONV="\r\n' +
  'set "ORCA_ORIG_MSYS2_ARG_CONV_EXCL="\r\n' +
  ':orca_msys_restored\r\n'

export function buildSetupRunnerCommand(
  runnerScriptPath: string,
  platform: SetupRunnerCommandPlatform,
  shell?: SetupRunnerShell
): string {
  return resolveSetupRunnerCommand(runnerScriptPath, platform, shell).command
}

export function getSetupRunnerCommandPlatformForPath(
  runnerScriptPath: string,
  fallbackPlatform: SetupRunnerCommandPlatform
): SetupRunnerCommandPlatform {
  if (isWindowsAbsolutePathLike(runnerScriptPath)) {
    return 'windows'
  }
  if (runnerScriptPath.startsWith('/')) {
    return 'posix'
  }
  return fallbackPlatform
}

export function resolveSetupRunnerCommand(
  runnerScriptPath: string,
  platform: SetupRunnerCommandPlatform,
  shell?: SetupRunnerShell
): SetupRunnerCommandResolution {
  if (platform === 'windows') {
    if (isWslUncPath(runnerScriptPath)) {
      const linuxPath = wslUncToLinuxPath(runnerScriptPath)
      return {
        command: `bash ${quotePosixShellUnlessPlainNoAt(linuxPath)}`,
        runnerScriptPathForShell: linuxPath,
        shell: 'posix'
      }
    }
    if (runnerScriptPath.startsWith('/') && !isWindowsAbsolutePathLike(runnerScriptPath)) {
      return {
        command: `bash ${quotePosixShellUnlessPlainNoAt(runnerScriptPath)}`,
        runnerScriptPathForShell: runnerScriptPath,
        shell: 'posix'
      }
    }
    // Runner extension decides its interpreter; a POSIX terminal still sends batch files to cmd.
    const cmdRunnerFile = isWindowsCmdRunnerPath(runnerScriptPath)
    if (!cmdRunnerFile && (shell?.family === 'posix' || /\.sh$/i.test(runnerScriptPath))) {
      // Why: WSL shells need /mnt/... paths, while Git Bash expects /c/... when replaying deferred setup scripts.
      if (isWslExecutable(shell?.executable)) {
        const wslPath = nativeWindowsPathToWslShellPath(runnerScriptPath)
        return {
          command: `bash ${quotePosixShellUnlessPlainNoAt(wslPath)}`,
          runnerScriptPathForShell: wslPath,
          shell: 'posix'
        }
      }
      // Why: queued setup launches can outlive the process that generated them, so convert native paths before handing off to POSIX shells.
      const posixPath = nativeWindowsPathToPosixShellPath(runnerScriptPath)
      return {
        command: `bash ${quotePosixShellUnlessPlainNoAt(posixPath)}`,
        runnerScriptPathForShell: posixPath,
        shell: 'posix'
      }
    }
    if (
      shell?.family === 'posix' &&
      !isWslExecutable(shell.executable) &&
      !windowsRunnerPathNeedsCmdGuard(runnerScriptPath)
    ) {
      // Prevent Git Bash from rewriting /d and /c (#6896) without wrapping in powershell.exe -EncodedCommand (#14233).
      // Snapshot the caller's MSYS path-conversion vars so buildWindowsRunnerScript restores them before user setup runs.
      return {
        command: `ORCA_MSYS_RESTORE=1 ORCA_ORIG_MSYS_NO_PATHCONV="\${MSYS_NO_PATHCONV-}" ORCA_ORIG_MSYS2_ARG_CONV_EXCL="\${MSYS2_ARG_CONV_EXCL-}" MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' cmd.exe /d /c ${quotePosixShell(runnerScriptPath)}`,
        runnerScriptPathForShell: runnerScriptPath,
        shell: 'windows'
      }
    }
    return {
      // Guard hostile cmd path characters and WSL interop with delayed expansion through
      // PowerShell ProcessStartInfo; retain plain invocation for other cases.
      command:
        shell?.family === 'posix' || windowsRunnerPathNeedsCmdGuard(runnerScriptPath)
          ? buildWindowsCmdRunnerDelayedLaunchCommand(runnerScriptPath)
          : `cmd.exe /c ${quoteCmdDoubleQuoted(runnerScriptPath)}`,
      runnerScriptPathForShell: runnerScriptPath,
      shell: 'windows'
    }
  }

  return {
    command: `bash ${quotePosixShellUnlessPlainNoAt(runnerScriptPath)}`,
    runnerScriptPathForShell: runnerScriptPath,
    shell: 'posix'
  }
}

/** True when the runner file is a batch script, which only cmd can execute. */
export function isWindowsCmdRunnerPath(runnerScriptPath: string): boolean {
  return /\.(cmd|bat)$/i.test(runnerScriptPath)
}

export function isWslUncPath(path: string): boolean {
  const normalized = path.replace(/\\/g, '/')
  return /^\/\/(wsl\.localhost|wsl\$)\//i.test(normalized)
}

export function wslUncToLinuxPath(windowsPath: string): string {
  // Shared parser: it also decodes WSL's stand-ins, so `proj\uF03Av2` is `proj:v2` in the guest.
  return parseWslUncPath(windowsPath)?.linuxPath ?? '/'
}

export function nativeWindowsPathToPosixShellPath(value: string): string {
  const driveMatch = value.match(/^([A-Za-z]):[\\/](.*)$/)
  if (driveMatch) {
    return `/${driveMatch[1].toLowerCase()}/${driveMatch[2].replace(/\\/g, '/')}`
  }
  return value.replace(/\\/g, '/')
}

function nativeWindowsPathToWslShellPath(value: string): string {
  const driveMatch = value.match(/^([A-Za-z]):[\\/](.*)$/)
  if (driveMatch) {
    return `/mnt/${driveMatch[1].toLowerCase()}/${driveMatch[2].replace(/\\/g, '/')}`
  }
  return value.replace(/\\/g, '/')
}

function isWslExecutable(value: string | undefined): boolean {
  const basename = value?.trim().replaceAll('\\', '/').split('/').pop()?.toLowerCase() ?? ''
  return basename === 'wsl.exe' || basename === 'wsl'
}

/**
 * Exit code the success clause exits with. Only that clause produces it, so a shell that quits on
 * its own before setup is delivered (rc file runs `exit`) cannot pass for a successful setup.
 */
export const SETUP_SUCCESS_EXIT_CODE = 79
const SETUP_SUCCESS_EXIT_SUFFIX = ` && exit ${SETUP_SUCCESS_EXIT_CODE}`
// Why: Windows PowerShell 5.1 cannot parse `&&`; this form also runs in pwsh.
const POWERSHELL_SETUP_SUCCESS_EXIT_SUFFIX = `; if ($LASTEXITCODE -eq 0) { exit ${SETUP_SUCCESS_EXIT_CODE} }`

/**
 * Appends a clause that exits the pane's shell when the setup command succeeds, so the pane
 * closes the way a typed `exit` closes it. `windowsTerminalShell` is the configured terminal
 * shell, needed because a cmd-family launch only says the runner is batch, not what types it.
 */
function appendShellExitOnSetupSuccess(
  command: string,
  platform: SetupRunnerCommandPlatform,
  shell: SetupRunnerShell | undefined,
  windowsTerminalShell: string | undefined
): string {
  if (platform === 'posix' || shell?.family === 'posix') {
    return `${command}${SETUP_SUCCESS_EXIT_SUFFIX}`
  }
  // Why: no launch shell means a remote Windows host whose shell we cannot name; leave it open.
  if (!shell) {
    return command
  }
  const basename =
    windowsTerminalShell?.trim().replaceAll('\\', '/').split('/').pop()?.toLowerCase() ?? ''
  if (['cmd', 'cmd.exe', 'wsl', 'wsl.exe'].includes(basename)) {
    return `${command}${SETUP_SUCCESS_EXIT_SUFFIX}`
  }
  // Why: PowerShell is the default and also the fallback when a configured Git Bash is missing.
  return `${command}${POWERSHELL_SETUP_SUCCESS_EXIT_SUFFIX}`
}

/** Honours the "Close setup tab when it succeeds" setting for a command that launches setup. */
export function applySetupAutoCloseSetting(
  command: string,
  platform: SetupRunnerCommandPlatform,
  shell: SetupRunnerShell | undefined,
  settings:
    | Partial<Pick<GlobalSettings, 'closeSetupTabOnSuccess' | 'terminalWindowsShell'>>
    | null
    | undefined
): string {
  return settings?.closeSetupTabOnSuccess === true
    ? appendShellExitOnSetupSuccess(command, platform, shell, settings.terminalWindowsShell)
    : command
}

/** True when a shell launched with `command` exited through the setup success clause. */
export function exitedOnSetupSuccess(command: string | undefined, exitCode: number): boolean {
  return (
    exitCode === SETUP_SUCCESS_EXIT_CODE &&
    command !== undefined &&
    (command.endsWith(SETUP_SUCCESS_EXIT_SUFFIX) ||
      command.endsWith(POWERSHELL_SETUP_SUCCESS_EXIT_SUFFIX))
  )
}
