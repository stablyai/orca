import { tmpdir } from 'node:os'
import { basename, join, win32 as pathWin32 } from 'node:path'
import { statSync } from 'node:fs'
import { stat } from 'node:fs/promises'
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
import {
  writeShellWrapperFiles,
  writeShellWrapperFilesAsync
} from '../../pty/shell-startup/shell-wrapper-file-writer'
import {
  buildDaemonShellReadyWrapperFiles,
  getDaemonShellReadyWrapperPaths
} from './daemon-shell-ready-wrapper-fileset'
import {
  inheritedZdotdirEnv,
  resolveInheritedZdotdir,
  resolveInheritedZdotdirAsync
} from '../../pty/shell-startup/zsh-wrapper-dir-ownership'
import { SHELL_READY_MARKER } from './daemon-shell-ready-marker'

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

async function shellReadyWrappersExistAsync(root: string): Promise<boolean> {
  const sizes = await Promise.all(
    getRequiredShellReadyWrapperPaths(root).map((path) =>
      stat(path).then(
        (stats) => stats.size,
        () => 0
      )
    )
  )
  return sizes.every((size) => size > 0)
}

async function checkOrWriteShellReadyWrappers(): Promise<boolean> {
  const root = getShellReadyWrapperRoot()
  if (await shellReadyWrappersExistAsync(root)) {
    return true
  }
  const written = await writeShellWrapperFilesAsync(
    buildDaemonShellReadyWrapperFiles(root),
    '[daemon/shell-ready]'
  )
  return written && (await shellReadyWrappersExistAsync(root))
}

let pendingShellReadyWrappers: Promise<boolean> | null = null

function ensureShellReadyWrappersAsync(): Promise<boolean> {
  if (process.platform === 'win32') {
    return Promise.resolve(false)
  }
  // Panes restored together share one check instead of each rewriting the wrapper files.
  pendingShellReadyWrappers ??= checkOrWriteShellReadyWrappers().finally(() => {
    pendingShellReadyWrappers = null
  })
  return pendingShellReadyWrappers
}

/** File checks getShellLaunchConfig would otherwise run synchronously. */
export type PreparedShellLaunch = { wrappersReady: boolean; inheritedZdotdir: string | null }

/** Non-blocking shell launch file checks for main-thread spawns; pass the result as `prepared`. */
export async function prepareShellLaunchAsync(): Promise<PreparedShellLaunch> {
  const [wrappersReady, inheritedZdotdir] = await Promise.all([
    ensureShellReadyWrappersAsync(),
    resolveInheritedZdotdirAsync(process.env)
  ])
  return { wrappersReady, inheritedZdotdir }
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

export type ShellLaunchConfig = {
  args: string[] | null
  env: Record<string, string>
  supportsReadyMarker: boolean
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
    inheritedXdgDataDirs: string | undefined
    shellArgs?: readonly string[]
    /** Result of prepareShellLaunchAsync; omitted means check synchronously. */
    prepared?: PreparedShellLaunch
  }
): ShellLaunchConfig {
  const shellName = pathWin32.basename(basename(shellPath)).toLowerCase()
  const prepared = options?.prepared
  const wrappersUsable = (): boolean => prepared?.wrappersReady ?? ensureShellReadyWrappers()

  if (shellName === 'zsh') {
    if (features.length === 0) {
      return UNWRAPPED
    }
    if (!wrappersUsable()) {
      // Fall back rather than point ZDOTDIR at incomplete wrappers that suppress user config.
      return { args: ['-l'], env: {}, supportsReadyMarker: false }
    }
    return {
      args: ['-l'],
      env: {
        ...inheritedZdotdirEnv(
          prepared ? prepared.inheritedZdotdir : resolveInheritedZdotdir(process.env)
        ),
        ZDOTDIR: join(getShellReadyWrapperRoot(), 'zsh'),
        [SHELL_STARTUP_FEATURE_ENV]: encodeShellStartupFeatures(features)
      },
      supportsReadyMarker: features.includes('ready')
    }
  }

  if (shellName === 'bash') {
    if (features.length === 0 || !wrappersUsable()) {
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
  if (shellName === 'fish' && wrappersUsable()) {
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
