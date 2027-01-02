import { win32 as pathWin32 } from 'node:path'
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
import {
  isWindowsCustomShellLaunch,
  type WindowsCustomShellOptions
} from '#shared/shell/launch/terminal-default-shell'

/** cmd.exe's own documented ceiling; callers that go through sshd budget below it. */
export const CMD_EXE_COMMAND_LINE_MAX_CHARS = 8191
const STARTUP_COMMAND_TEXT_MAX_CHARS = 6000
// CreateProcess takes 32,766 chars: the other switches need 35, leaving 731 for the exe path. cwd is already in the payload.
const POWERSHELL_ENCODED_COMMAND_ARG_MAX_CHARS = 32_000
const POWERSHELL_STARTUP_COMMAND_ENV = 'ORCA_POWERSHELL_STARTUP_COMMAND'
// Windows caps one variable, name included, at 32,767 chars.
const POWERSHELL_STARTUP_COMMAND_ENV_MAX_CHARS = 32_000
// Clears the variable before the command runs, so the agent does not inherit it.
// Invoke-Expression resets $?, which the prompt reports as the agent's exit status, so restore it last.
const POWERSHELL_RUN_STARTUP_COMMAND_FROM_ENV = `Invoke-Expression ((& { $env:${POWERSHELL_STARTUP_COMMAND_ENV}; $env:${POWERSHELL_STARTUP_COMMAND_ENV} = $null }) + "\`n\`$Global:__OrcaStartupOk = \`$?"); if (-not $Global:__OrcaStartupOk) { Write-Error "failure" -ea ignore }`
// On CJK Windows (CP 932/936/949/950), chcp fills the screen with literal spaces on switch;
// clear only the viewport (no CSI 3 J) for those four so non-CJK AutoRun banners stay intact.
// `ver > nul` inside `&& (...)` resets set /p's ERRORLEVEL=1 so `|| chcp 65001` does not re-run.
const CMD_UTF8_SETUP_COMMAND =
  '(chcp | findstr /r /c:\\^<932\\^> /c:\\^<936\\^> /c:\\^<949\\^> /c:\\^<950\\^> > nul && (chcp 65001 > nul & (<nul set /p=\x1b[2J\x1b[H) & ver > nul) || chcp 65001 > nul)'
export const ORCA_CODEX_LAUNCH_PREFLIGHT_CMD_QUOTE_ENV = 'ORCA_CODEX_LAUNCH_PREFLIGHT_CMD_QUOTE'
const CMD_CODEX_LAUNCH_PREFLIGHT = `if defined ORCA_CODEX_LAUNCH_PREFLIGHT call %${ORCA_CODEX_LAUNCH_PREFLIGHT_CMD_QUOTE_ENV}%%ORCA_CODEX_LAUNCH_PREFLIGHT%%${ORCA_CODEX_LAUNCH_PREFLIGHT_CMD_QUOTE_ENV}% agent hooks prepare-codex > nul 2>&1`
// Git Bash inherits OEM codepage; select UTF-8 before TUIs write bytes, keep startup working if
// chcp.com is missing, and clear chcp's CJK screen-fill only when leaving CP 932/936/949/950.
const GIT_BASH_UTF8_SETUP_COMMAND =
  'cp=$(chcp.com 2>/dev/null); case "${cp//[!0-9]/}" in 65001) ;; 932|936|949|950) chcp.com 65001 >/dev/null 2>&1; printf \'\\033[2J\\033[H\' ;; *) chcp.com 65001 >/dev/null 2>&1 ;; esac'
const GIT_BASH_UTF8_LOGIN_COMMAND = `${GIT_BASH_UTF8_SETUP_COMMAND}; exec "$BASH" --login -i`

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
  return `${GIT_BASH_UTF8_SETUP_COMMAND}; exec "$BASH" ${bashArgs}`
}

/** Shared local/daemon resolution prevents shell-preference drift between execution paths. */
export type WindowsShellLaunchArgs = {
  shellArgs: string[]
  /** Startup is already in argv; suppress a second stdin write. */
  startupCommandDeliveredInShellArgs?: boolean
  /** Extra variables shellArgs reads; add them to this shell's spawn only. */
  spawnEnv?: Record<string, string>
  /** Native node-pty cwd; WSL launches from Windows home and performs guest cd through argv. */
  effectiveCwd: string
  /** Requested path to validate even when WSL launches from a different native cwd. */
  validationCwd: string
}

export type WindowsShellWslContext = {
  distro: string
  treatPosixCwdAsWsl?: boolean
}

export function resolveWindowsCustomShellLaunch(
  options: WindowsCustomShellOptions,
  cwd: string
): (WindowsShellLaunchArgs & { shellPath: string }) | undefined {
  if (!isWindowsCustomShellLaunch(options)) {
    return undefined
  }
  const nativeCwd = msysDrivePathToWindows(cwd)
  return {
    shellPath: options.shellOverride,
    shellArgs: options.terminalShellArgs,
    effectiveCwd: nativeCwd,
    validationCwd: nativeCwd
  }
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
  startupCommand?: string
): {
  encodedCommand: string
  startupCommandDeliveredInShellArgs?: boolean
  spawnEnv?: Record<string, string>
} {
  const bootstrap = `${getPowerShellOsc133Bootstrap()}${getPowerShellRestoreCwdCommand(cwd)}`
  if (!startupCommand || startupCommand.length > POWERSHELL_STARTUP_COMMAND_ENV_MAX_CHARS) {
    return { encodedCommand: encodePowerShellCommand(bootstrap) }
  }

  const startupScript = `${bootstrap}\n${getPowerShellOsc133StartupCommandMark()}\n`
  const encodedCommand = encodePowerShellCommand(`${startupScript}${startupCommand}`)
  // UTF-16/base64 expands each payload char to 2.67 argument chars.
  if (encodedCommand.length <= POWERSHELL_ENCODED_COMMAND_ARG_MAX_CHARS) {
    return { encodedCommand, startupCommandDeliveredInShellArgs: true }
  }

  const encodedEnvCommand = encodePowerShellCommand(
    `${startupScript}${POWERSHELL_RUN_STARTUP_COMMAND_FROM_ENV}`
  )
  // An environment variable cannot hold a NUL, and the terminal host rejects unpaired surrogates in its JSON.
  if (
    startupCommand.includes('\0') ||
    !startupCommand.isWellFormed() ||
    encodedEnvCommand.length > POWERSHELL_ENCODED_COMMAND_ARG_MAX_CHARS
  ) {
    return { encodedCommand: encodePowerShellCommand(bootstrap) }
  }

  // Typing a long command crashes PSReadLine (#31540).
  return {
    encodedCommand: encodedEnvCommand,
    startupCommandDeliveredInShellArgs: true,
    spawnEnv: { [POWERSHELL_STARTUP_COMMAND_ENV]: startupCommand }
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
  codexLaunchPreflightCommand?: string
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
    const { encodedCommand, ...startupDelivery } = getPowerShellEncodedCommand(
      nativeCwd,
      startupCommand
    )
    // Windows status requires OSC 133 prompt/readline hooks after profiles; encoded delivery follows powershell-osc133-bootstrap.ts MDE review.
    return {
      shellArgs: ['-NoLogo', '-NoExit', '-EncodedCommand', encodedCommand],
      ...startupDelivery,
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
