import {
  quoteCmdDoubleQuoted,
  quotePosixShell,
  quotePosixShellUnlessPlainNoAt
} from '../../shell/launch/shell-argument-quoting'
import { isWindowsAbsolutePathLike } from '../../file-access/cross-platform-path'
import { parseWslUncPath } from '../../file-access/wsl-paths'
import {
  buildWindowsCmdRunnerDelayedLaunchCommand,
  windowsRunnerPathNeedsCmdGuard
} from '../../shell/launch/windows-cmd-runner-delayed-launch'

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
