import { tmpdir } from 'node:os'
import { basename, join, win32 as pathWin32 } from 'node:path'
import { statSync } from 'node:fs'
import { encodePowerShellCommand } from '../../../shared/shell/launch/powershell-command-encoding'
import {
  getPowerShellOsc133Bootstrap,
  isPowerShellExecutableName
} from '../../pty/shell-startup/powershell-osc133-bootstrap'
import { getFishCodexShellLaunchPreflight } from '../../../shared/shell/launch/agents/codex-shell-function'
import { getFishClaudeShellFunction } from '../../../shared/shell/launch/agents/claude-shell-function'
import { getFishXdgDataDirsLaunchEnv } from '../../pty/shell-startup/fish-xdg-data-dirs-handoff'
import { getFishShellReadyInitCommand } from '../../pty/shell-startup/shell-templates'
import {
  encodeShellStartupFeatures,
  SHELL_STARTUP_FEATURE_ENV,
  type ShellStartupFeature
} from '../../pty/shell-startup/shell-startup-features'
import { resolveShellWrapperRoot } from '../../pty/shell-startup/shell-wrapper-content-address'
import { writeShellWrapperFiles } from '../../pty/shell-startup/shell-wrapper-file-writer'
import {
  buildDaemonShellReadyWrapperFiles,
  getDaemonShellReadyWrapperPaths
} from './daemon-shell-ready-wrapper-fileset'
import {
  inheritedZdotdirEnv,
  resolveInheritedZdotdir
} from '../../pty/shell-startup/zsh-wrapper-dir-ownership'
import { SHELL_READY_MARKER } from './daemon-shell-ready-marker'
import { isWslShellName } from '../../../shared/shell/launch/local-windows-terminal-runtime'
import { addWslEnvKeys } from '../../../shared/shell/wsl/wsl-env'
import { POSIX_SHELL_STARTUP_COMMAND_ENV } from '../../pty/shell-startup/posix-shell-startup-command'

const ORCA_USER_DATA_PATH_ENV = 'ORCA_USER_DATA_PATH'

function getShellReadyWrapperBaseDir(): string {
  const userDataPath = process.env[ORCA_USER_DATA_PATH_ENV]
  // Isolate content-addressed trees from older daemons that overwrite the legacy shell-ready directory.
  // Temp fallback serves old/test launchers; production supplies ORCA_USER_DATA_PATH.
  // Only file sizes are checked, so do not use the shared-temp fallback in production.
  return join(userDataPath || tmpdir(), userDataPath ? 'shell-wrappers' : 'orca-shell-wrappers')
}

// Cache the digest per base directory so changing ORCA_USER_DATA_PATH selects a fresh root.
let cachedShellReadyWrapperRoot: { baseDir: string; root: string } | null = null

export function getShellReadyWrapperRoot(): string {
  const baseDir = getShellReadyWrapperBaseDir()
  if (cachedShellReadyWrapperRoot?.baseDir !== baseDir) {
    cachedShellReadyWrapperRoot = {
      baseDir,
      root: resolveShellWrapperRoot(baseDir, buildDaemonShellReadyWrapperFiles)
    }
  }
  return cachedShellReadyWrapperRoot.root
}

function getRequiredShellReadyWrapperPaths(root = getShellReadyWrapperRoot()): readonly string[] {
  return getDaemonShellReadyWrapperPaths(root)
}

// A zero-byte .zshenv can suppress user config, so mere file presence is insufficient.
function shellReadyWrappersExist(): boolean {
  return getRequiredShellReadyWrapperPaths().every((path) => {
    try {
      return statSync(path).size > 0
    } catch {
      return false
    }
  })
}

function ensureShellReadyWrappers(): boolean {
  if (process.platform === 'win32') {
    return false
  }
  const root = getShellReadyWrapperRoot()
  // Reuse nonempty files at the content-derived path to avoid replacing live wrappers on each spawn.
  if (!shellReadyWrappersExist()) {
    const written = writeShellWrapperFiles(
      buildDaemonShellReadyWrapperFiles(root),
      '[daemon/shell-ready]'
    )
    if (!written || !shellReadyWrappersExist()) {
      return false
    }
  }

  return true
}

export function resolvePtyShellPath(env: Record<string, string>): string {
  if (process.platform === 'win32') {
    return env.ORCA_TERMINAL_WINDOWS_SHELL || 'powershell.exe'
  }
  return env.SHELL || process.env.SHELL || '/bin/zsh'
}

/** Resolve the requested Unix shell before executable fallback. */
export function resolveUnixPaneShellPath(
  env: Record<string, string>,
  shellOverride: string | undefined,
  defaultShell: string | undefined
): string {
  return shellOverride || defaultShell?.trim() || resolvePtyShellPath(env)
}

export function shellPathSupportsPtyStartupBarrier(shellPath: string): boolean {
  const shellName = pathWin32.basename(basename(shellPath)).toLowerCase()
  // Fish needs readiness gating to avoid losing startup commands during slow prompt initialization.
  return shellName === 'zsh' || shellName === 'bash' || shellName === 'fish'
}

/**
 * A wsl.exe PTY always runs Orca's guest login-shell script, which emits the ready marker through the
 * guest bash/zsh wrapper or, for a guest shell without one, itself. So the host can hold a startup
 * command behind the barrier even though the host-visible shell is wsl.exe.
 */
export function ptyLaunchSupportsStartupBarrier(shellPath: string): boolean {
  return shellPathSupportsPtyStartupBarrier(shellPath) || isWslShellName(shellPath)
}

/**
 * The Windows daemon launches wsl.exe for exactly the panes with a WSL context or a wsl shell
 * (shell-launch-plan.ts); cmd, PowerShell and Git Bash resolve to '' and keep writing at once.
 */
export function resolveWindowsBarrierShellPath(args: {
  wslDistro: string | undefined
  shellOverride: string | undefined
}): string {
  return args.wslDistro || isWslShellName(args.shellOverride) ? 'wsl.exe' : ''
}

/** Ask the guest script for the ready marker only when a startup command waits on it. */
export function addWslShellReadyFeatureEnv(
  env: Record<string, string>,
  hasStartupCommand: boolean
): void {
  delete env[SHELL_STARTUP_FEATURE_ENV]
  if (!hasStartupCommand) {
    return
  }
  env[SHELL_STARTUP_FEATURE_ENV] = encodeShellStartupFeatures(['ready'])
  addWslEnvKeys(env, [`${SHELL_STARTUP_FEATURE_ENV}/u`])
}

export type ShellLaunchConfig = {
  args: string[] | null
  env: Record<string, string>
  supportsReadyMarker: boolean
  /** The wrapper runs the startup command itself from its first line editor; nothing may type it. */
  startupCommandDeliveredByWrapper?: boolean
}

const UNWRAPPED: ShellLaunchConfig = {
  args: null,
  env: {},
  supportsReadyMarker: false
}

export function getShellLaunchConfig(
  shellPath: string,
  features: readonly ShellStartupFeature[],
  options?: {
    hasStartupCommand?: boolean
    /** zsh only: hand this command to the wrapper instead of typing it after the ready marker. */
    startupCommand?: string
    inheritedXdgDataDirs: string | undefined
    inheritedZdotdir?: string | undefined
    shellArgs?: readonly string[]
  }
): ShellLaunchConfig {
  const shellName = pathWin32.basename(basename(shellPath)).toLowerCase()

  if (shellName === 'zsh') {
    if (features.length === 0) {
      return UNWRAPPED
    }
    if (!ensureShellReadyWrappers()) {
      // Fall back rather than point ZDOTDIR at incomplete wrappers that suppress user config.
      return { args: ['-l'], env: {}, supportsReadyMarker: false }
    }
    const zdotdirSource =
      options?.inheritedZdotdir !== undefined
        ? { ...process.env, ZDOTDIR: options.inheritedZdotdir }
        : process.env
    // Typed startup lines race user rc files that read the TTY (oh-my-zsh's update question took the first key).
    const startupCommand = options?.startupCommand || undefined
    const wrapperFeatures =
      startupCommand !== undefined && !features.includes('startup')
        ? [...features, 'startup' as const]
        : features
    return {
      args: ['-l'],
      env: {
        ...inheritedZdotdirEnv(resolveInheritedZdotdir(zdotdirSource)),
        ZDOTDIR: join(getShellReadyWrapperRoot(), 'zsh'),
        [SHELL_STARTUP_FEATURE_ENV]: encodeShellStartupFeatures(wrapperFeatures),
        ...(startupCommand !== undefined
          ? { [POSIX_SHELL_STARTUP_COMMAND_ENV]: startupCommand }
          : {})
      },
      supportsReadyMarker: features.includes('ready'),
      ...(startupCommand !== undefined ? { startupCommandDeliveredByWrapper: true } : {})
    }
  }

  if (shellName === 'bash') {
    if (features.length === 0 || !ensureShellReadyWrappers()) {
      return UNWRAPPED
    }
    return {
      args: ['--rcfile', join(getShellReadyWrapperRoot(), 'bash', 'rcfile')],
      env: {
        [SHELL_STARTUP_FEATURE_ENV]: encodeShellStartupFeatures(features)
      },
      supportsReadyMarker: features.includes('ready')
    }
  }

  if (isPowerShellExecutableName(shellName)) {
    return {
      args: [
        '-NoLogo',
        '-NoExit',
        // Why base64 and not -Command: see powershell-osc133-bootstrap.ts (MDE review).
        '-EncodedCommand',
        encodePowerShellCommand(getPowerShellOsc133Bootstrap())
      ],
      env: {},
      supportsReadyMarker: false
    }
  }

  // Startup fish embeds feature selection in -C; plain panes use the environment handoff below.
  if (shellName === 'fish' && (features.includes('ready') || options?.hasStartupCommand)) {
    return {
      args: [
        '-l',
        '-C',
        `${getFishShellReadyInitCommand(SHELL_READY_MARKER, features.includes('ready'))}\n${getFishCodexShellLaunchPreflight() + getFishClaudeShellFunction()}`
      ],
      env: {},
      supportsReadyMarker: features.includes('ready')
    }
  }

  // Preserve plain fish argv by delivering integrations through its environment.
  if (shellName === 'fish' && ensureShellReadyWrappers()) {
    return {
      args: null,
      env: getFishXdgDataDirsLaunchEnv(
        getShellReadyWrapperRoot(),
        options?.inheritedXdgDataDirs,
        options?.shellArgs
      ),
      supportsReadyMarker: false
    }
  }

  return UNWRAPPED
}
