import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 as pathWin32 } from 'node:path'
import { isWindowsGitBashShellPath } from '../../../pty/shell-startup/git-bash'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import { toWindowsWslPath } from '../../../../shared/file-access/wsl-paths'
import { buildWslPaneCdCommand } from './wsl-pane-cd-command'
import { msysDrivePathToWindows } from '../../../../shared/file-access/cross-platform-path'
import {
  buildWslExecArgs,
  buildWslInteractiveLoginShellCommand
} from '../../../../shared/shell/wsl/wsl-login-shell-command'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import { getBashWrapperLaunchArgs } from '../../local-pty/local-pty-shell-ready'
import { ensureShellReadyWrappersAt } from '../../local-pty/local-pty-shell-ready-wrapper-generation'
import { encodePowerShellCommand } from '../../../../shared/shell/launch/powershell-command-encoding'
import {
  getPowerShellOsc133Bootstrap,
  getPowerShellOsc133StartupCommandMark
} from '../../../pty/shell-startup/powershell-osc133-bootstrap'
import { quoteStartupArg } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { WSL_GUEST_ROOT_MARKER_COMMAND } from '../../../../shared/shell/wsl/wsl-guest-root-marker'

/** cmd.exe's own documented ceiling; callers that go through sshd budget below it. */
export const CMD_EXE_COMMAND_LINE_MAX_CHARS = 8191
const STARTUP_COMMAND_TEXT_MAX_CHARS = 6000
// CreateProcess takes 32,766 chars: the other switches need 35, leaving 731 for the exe path. cwd is already in the payload.
const POWERSHELL_ENCODED_COMMAND_ARG_MAX_CHARS = 32_000
const POWERSHELL_STAGED_COMMAND_ARG_MAX_CHARS = 32_000
const CMD_UTF8_SETUP_COMMAND = 'chcp 65001 > nul'
export const ORCA_CODEX_LAUNCH_PREFLIGHT_CMD_QUOTE_ENV = 'ORCA_CODEX_LAUNCH_PREFLIGHT_CMD_QUOTE'
const CMD_CODEX_LAUNCH_PREFLIGHT = `if defined ORCA_CODEX_LAUNCH_PREFLIGHT call %${ORCA_CODEX_LAUNCH_PREFLIGHT_CMD_QUOTE_ENV}%%ORCA_CODEX_LAUNCH_PREFLIGHT%%${ORCA_CODEX_LAUNCH_PREFLIGHT_CMD_QUOTE_ENV}% agent hooks prepare-codex > nul 2>&1`
// Git Bash inherits OEM codepage; select UTF-8 before TUIs write bytes, but keep startup working if chcp.com is missing.
const GIT_BASH_UTF8_LOGIN_COMMAND = 'chcp.com 65001 >/dev/null 2>&1; exec "$BASH" --login -i'

// Every Bash pane needs account-following wrappers; the rcfile also owns login startup.
function getGitBashLaunchCommand(): string {
  ensureShellReadyWrappersAt()
  const wrapperArgs = getBashWrapperLaunchArgs()
  if (!wrapperArgs) {
    return GIT_BASH_UTF8_LOGIN_COMMAND
  }
  const bashArgs = [...wrapperArgs, '-i']
    .map((arg) => (arg.startsWith('-') ? arg : quotePosixShell(arg.replace(/\\/g, '/'))))
    .join(' ')
  return `chcp.com 65001 >/dev/null 2>&1; exec "$BASH" ${bashArgs}`
}

/** Shared local/daemon resolution prevents shell-preference drift between execution paths. */
export type WindowsShellLaunchArgs = {
  shellArgs: string[]
  /** Startup is already in argv; suppress a second stdin write. */
  startupCommandDeliveredInShellArgs?: boolean
  /** Staged PowerShell command shared by every launch attempt. */
  startupCommandStaging?: WindowsPowerShellStartupCommandStaging
  /** Native node-pty cwd; WSL launches from Windows home and performs guest cd through argv. */
  effectiveCwd: string
  /** Requested path to validate even when WSL launches from a different native cwd. */
  validationCwd: string
}

export type WindowsPowerShellStartupCommandStaging = {
  directoryPath: string
  scriptPath: string
  cleanup: () => void
}

export function isWindowsPowerShellShellPath(shellPath: string): boolean {
  const basename = pathWin32.basename(shellPath).toLowerCase()
  return basename === 'pwsh.exe' || basename === 'powershell.exe'
}

export type WindowsShellWslContext = {
  distro: string
  treatPosixCwdAsWsl?: boolean
}

function getCmdShellArgStartupCommand(command?: string): string | null {
  if (!command || command.length > STARTUP_COMMAND_TEXT_MAX_CHARS) {
    return null
  }
  // C-runtime escaping mutates cmd /K quotes and trailing backslashes, and cmd /K stops at CR/LF;
  // interactive stdin preserves all three.
  if (command.includes('"') || /[\r\n]/.test(command) || command.endsWith('\\')) {
    return null
  }
  const commandArg = `${CMD_UTF8_SETUP_COMMAND} & ${command}`
  if (commandArg.length > CMD_EXE_COMMAND_LINE_MAX_CHARS) {
    return null
  }
  return command
}

function getPowerShellRestoreCwdCommand(cwd: string): string {
  // Profiles may change directory; restore requested PTY cwd afterward.
  return [
    '',
    `try { Set-Location -LiteralPath ${quoteStartupArg(cwd, 'powershell')} -ErrorAction Stop } catch { Write-Warning "Failed to restore working directory: $_" }`
  ].join('\n')
}

function getPowerShellEncodedCommand(
  cwd: string,
  startupCommand?: string,
  staging?: WindowsPowerShellStartupCommandStaging
): {
  encodedCommand: string
  startupCommandDeliveredInShellArgs?: boolean
  startupCommandStaging?: WindowsPowerShellStartupCommandStaging
} {
  const bootstrap = `${getPowerShellOsc133Bootstrap()}${getPowerShellRestoreCwdCommand(cwd)}`
  const bootstrapEncodedCommand = encodePowerShellCommand(bootstrap)
  if (!startupCommand) {
    return { encodedCommand: bootstrapEncodedCommand }
  }

  const startupMark = getPowerShellOsc133StartupCommandMark()
  const command = `${bootstrap}\n${startupMark}\n${startupCommand}`
  const encodedCommand = encodePowerShellCommand(command)
  // UTF-16/base64 expands each payload char to 2.67 argument chars; leave margin under CreateProcess 32,767-character limit.
  if (encodedCommand.length <= POWERSHELL_ENCODED_COMMAND_ARG_MAX_CHARS) {
    return {
      encodedCommand,
      startupCommandDeliveredInShellArgs: true
    }
  }

  let startupCommandStaging = staging
  if (!startupCommandStaging) {
    startupCommandStaging = stagePowerShellStartupCommand(startupCommand)
  }
  if (startupCommandStaging) {
    const scriptPath = quoteStartupArg(startupCommandStaging.scriptPath, 'powershell')
    const directoryPath = quoteStartupArg(startupCommandStaging.directoryPath, 'powershell')
    const stagedEncodedCommand = encodePowerShellCommand(
      `${bootstrap}
${startupMark}
Invoke-Expression (& {
    param([string] $__orcaStartupPath)
    try {
        Get-Content -LiteralPath $__orcaStartupPath -Raw -Encoding UTF8
    } finally {
        try { [System.IO.File]::Delete($__orcaStartupPath) } catch {}
        try { [System.IO.Directory]::Delete(${directoryPath}) } catch {}
    }
} ${scriptPath})`
    )
    if (stagedEncodedCommand.length <= POWERSHELL_STAGED_COMMAND_ARG_MAX_CHARS) {
      return {
        encodedCommand: stagedEncodedCommand,
        startupCommandDeliveredInShellArgs: true,
        startupCommandStaging
      }
    }
    if (!staging) {
      startupCommandStaging.cleanup()
    }
  }

  return { encodedCommand: bootstrapEncodedCommand }
}

function stagePowerShellStartupCommand(
  startupCommand: string
): WindowsPowerShellStartupCommandStaging | undefined {
  let directoryPath: string | undefined
  try {
    directoryPath = mkdtempSync(join(tmpdir(), 'orca-powershell-startup-'))
    const createdDirectoryPath = directoryPath
    const scriptPath = join(createdDirectoryPath, 'startup.ps1')
    writeFileSync(scriptPath, startupCommand, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    let cleaned = false
    return {
      directoryPath: createdDirectoryPath,
      scriptPath,
      cleanup: () => {
        if (cleaned) {
          return
        }
        try {
          rmSync(createdDirectoryPath, { recursive: true, force: true })
          cleaned = true
        } catch {
          // Cleanup must not replace the shell error with a temp-file error.
        }
      }
    }
  } catch {
    if (directoryPath) {
      try {
        rmSync(directoryPath, { recursive: true, force: true })
      } catch {
        // Best-effort cleanup for a partially created staging directory.
      }
    }
    return undefined
  }
}

function buildWslShellArgs(cwd: string | null, distro?: string): string[] {
  ensureShellReadyWrappersAt()
  const setupCommand = [
    buildWslPaneCdCommand(cwd),
    'export PATH="$HOME/.local/bin:$PATH"',
    // Before any user startup file: the PTY owner binds this guest root to its live terminal.
    WSL_GUEST_ROOT_MARKER_COMMAND,
    buildWslInteractiveLoginShellCommand()
  ].join(' && ')
  // Match the distro login shell used by environment detection, including customized zsh.
  return buildWslExecArgs(distro, ['sh', '-c', setupCommand])
}

/** Apply UTF-8/bootstrap profiles, preserve guest cwd, and share argv semantics across local and daemon spawns. */
export function resolveWindowsShellLaunchArgs(
  shellPath: string,
  cwd: string,
  defaultCwd: string,
  wslContext?: WindowsShellWslContext,
  startupCommand?: string,
  codexLaunchPreflightCommand?: string,
  startupCommandStaging?: WindowsPowerShellStartupCommandStaging
): WindowsShellLaunchArgs {
  const shellBasename = pathWin32.basename(shellPath).toLowerCase()
  const nativeCwd = msysDrivePathToWindows(cwd)

  if (shellBasename === 'cmd.exe') {
    const shellArgStartupCommand = getCmdShellArgStartupCommand(startupCommand)
    const startupCommands = [
      CMD_UTF8_SETUP_COMMAND,
      ...(codexLaunchPreflightCommand ? [CMD_CODEX_LAUNCH_PREFLIGHT] : []),
      ...(shellArgStartupCommand ? [shellArgStartupCommand] : [])
    ]
    return {
      shellArgs: ['/K', startupCommands.join(' & ')],
      ...(shellArgStartupCommand ? { startupCommandDeliveredInShellArgs: true } : {}),
      effectiveCwd: nativeCwd,
      validationCwd: nativeCwd
    }
  }

  if (shellBasename === 'powershell.exe' || shellBasename === 'pwsh.exe') {
    const powerShellCommand = getPowerShellEncodedCommand(
      nativeCwd,
      startupCommand,
      startupCommandStaging
    )
    // Windows status requires OSC 133 prompt/readline hooks after profiles; encoded delivery follows powershell-osc133-bootstrap.ts MDE review.
    return {
      shellArgs: ['-NoLogo', '-NoExit', '-EncodedCommand', powerShellCommand.encodedCommand],
      ...(powerShellCommand.startupCommandDeliveredInShellArgs
        ? { startupCommandDeliveredInShellArgs: true }
        : {}),
      ...(powerShellCommand.startupCommandStaging
        ? { startupCommandStaging: powerShellCommand.startupCommandStaging }
        : {}),
      effectiveCwd: nativeCwd,
      validationCwd: nativeCwd
    }
  }

  if (isWindowsGitBashShellPath(shellPath)) {
    return {
      shellArgs: ['-c', getGitBashLaunchCommand()],
      effectiveCwd: nativeCwd,
      validationCwd: nativeCwd
    }
  }

  if (shellBasename === 'wsl.exe') {
    const wslInfo = parseWslPath(cwd)
    if (wslInfo) {
      return {
        shellArgs: buildWslShellArgs(wslInfo.linuxPath, wslInfo.distro),
        effectiveCwd: defaultCwd,
        validationCwd: cwd
      }
    }
    if (wslContext?.treatPosixCwdAsWsl && cwd.startsWith('/')) {
      return {
        shellArgs: buildWslShellArgs(cwd, wslContext.distro),
        effectiveCwd: defaultCwd,
        validationCwd: toWindowsWslPath(cwd, wslContext.distro)
      }
    }
    const driveMatch = nativeCwd.replace(/\\/g, '/').match(/^([A-Za-z]):\/?(.*)$/)
    return {
      shellArgs: buildWslShellArgs(
        driveMatch ? `${driveMatch[1]}:\\${driveMatch[2]}` : null,
        wslContext?.distro
      ),
      effectiveCwd: defaultCwd,
      validationCwd: nativeCwd
    }
  }

  return {
    shellArgs: [],
    effectiveCwd: nativeCwd,
    validationCwd: nativeCwd
  }
}
