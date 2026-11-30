import { tmpdir } from 'node:os'
import { basename, isAbsolute, join, relative, win32 as pathWin32 } from 'node:path'
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { encodePowerShellCommand } from '../../../shared/shell/launch/powershell-command-encoding'
import {
  getPowerShellOsc133Bootstrap,
  isPowerShellExecutableName
} from '../../pty/shell-startup/powershell-osc133-bootstrap'
import {
  fishArgsSkipConfig,
  getFishXdgDataDirsLaunchEnv
} from '../../pty/shell-startup/fish-xdg-data-dirs-handoff'
import {
  encodeShellStartupFeatures,
  SHELL_STARTUP_FEATURE_ENV,
  type ShellStartupFeature
} from '../../pty/shell-startup/shell-startup-features'
import { resolveShellWrapperRoot } from '../../pty/shell-startup/shell-wrapper-content-address'
import { writeShellWrapperFiles } from '../../pty/shell-startup/shell-wrapper-file-writer'
import {
  buildDaemonShellReadyWrapperFiles,
  buildFishStartupInit,
  getDaemonShellReadyWrapperPaths,
  getFishStartupInitPath,
  getShellWrapperContractPath,
  SHELL_WRAPPER_CONTRACT
} from './daemon-shell-ready-wrapper-fileset'
import {
  inheritedZdotdirEnv,
  resolveInheritedZdotdir
} from '../../pty/shell-startup/zsh-wrapper-dir-ownership'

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
function wrapperTreeComplete(root: string): boolean {
  return getRequiredShellReadyWrapperPaths(root).every((path) => {
    try {
      return statSync(path).size > 0
    } catch {
      return false
    }
  })
}

function insideDir(dir: string, path: string): boolean {
  const inside = relative(dir, path)
  return inside !== '' && !inside.startsWith('..') && !isAbsolute(inside)
}

// Why: a daemon outlives app updates, so the app writes its own wrappers and names them per spawn.
// Their entry paths (`getDaemonShellReadyWrapperPaths`) are a contract with older daemons: never move them.
// Symlinks are resolved first: what the shell sources must really live in this profile's wrapper dir.
function appWrapperRoot(root: string | undefined): string | null {
  if (process.platform === 'win32' || !root || !isAbsolute(root)) {
    return null
  }
  try {
    const realBase = realpathSync(getShellReadyWrapperBaseDir())
    const realRoot = realpathSync(root)
    if (!insideDir(realBase, realRoot)) {
      return null
    }
    const files = getRequiredShellReadyWrapperPaths(realRoot)
    const regular = files.every((path) => {
      const stat = lstatSync(path)
      return stat.isFile() && stat.size > 0 && insideDir(realRoot, realpathSync(path))
    })
    if (!regular) {
      return null
    }
    // Size first: a wrong-sized contract is rejected without reading it.
    const contractPath = getShellWrapperContractPath(realRoot)
    if (lstatSync(contractPath).size !== Buffer.byteLength(SHELL_WRAPPER_CONTRACT)) {
      return null
    }
    return readFileSync(contractPath, 'utf8') === SHELL_WRAPPER_CONTRACT ? realRoot : null
  } catch {
    return null
  }
}

function appFishStartupInit(appRoot: string | undefined, emitReadyMarker: boolean): string | null {
  const root = appWrapperRoot(appRoot)
  // Only defines functions, so plain `source` (every fish version) matches the inline `-C` text.
  return root ? `source ${quoteFish(getFishStartupInitPath(root, emitReadyMarker))}` : null
}

// fish single quotes treat `\\` and `\'` as escapes, unlike POSIX ones.
function quoteFish(value: string): string {
  return `'${value.replace(/[\\']/g, '\\$&')}'`
}

function resolveSpawnWrapperRoot(appRoot: string | undefined): string | null {
  return appWrapperRoot(appRoot) ?? (ensureShellReadyWrappers() ? getShellReadyWrapperRoot() : null)
}

let preparedAppWrapperRoot: { root: string; prepared: string | null } | null = null

/** App side: write this build's wrappers once per root (content-addressed) and return the root to send. */
export function prepareAppShellWrapperRoot(): string | null {
  const root = getShellReadyWrapperRoot()
  // A failed write is not retried per spawn on Electron main; the daemon uses its own wrappers.
  if (preparedAppWrapperRoot?.root !== root) {
    preparedAppWrapperRoot = { root, prepared: ensureShellReadyWrappers() ? root : null }
  }
  return preparedAppWrapperRoot.prepared
}

function ensureShellReadyWrappers(): boolean {
  if (process.platform === 'win32') {
    return false
  }
  const root = getShellReadyWrapperRoot()
  // Reuse nonempty files at the content-derived path to avoid replacing live wrappers on each spawn.
  if (!wrapperTreeComplete(root)) {
    const written = writeShellWrapperFiles(
      buildDaemonShellReadyWrapperFiles(root),
      '[daemon/shell-ready]'
    )
    if (!written || !wrapperTreeComplete(root)) {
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
    appWrapperRoot?: string
  }
): ShellLaunchConfig {
  const shellName = pathWin32.basename(basename(shellPath)).toLowerCase()

  if (shellName === 'zsh') {
    if (features.length === 0) {
      return UNWRAPPED
    }
    const root = resolveSpawnWrapperRoot(options?.appWrapperRoot)
    if (!root) {
      // Fall back rather than point ZDOTDIR at incomplete wrappers that suppress user config.
      return { args: ['-l'], env: {}, supportsReadyMarker: false }
    }
    return {
      args: ['-l'],
      env: {
        ...inheritedZdotdirEnv(resolveInheritedZdotdir(process.env)),
        ZDOTDIR: join(root, 'zsh'),
        [SHELL_STARTUP_FEATURE_ENV]: encodeShellStartupFeatures(features)
      },
      supportsReadyMarker: features.includes('ready')
    }
  }

  if (shellName === 'bash') {
    const root = features.length === 0 ? null : resolveSpawnWrapperRoot(options?.appWrapperRoot)
    if (!root) {
      return UNWRAPPED
    }
    return {
      args: ['--rcfile', join(root, 'bash', 'rcfile')],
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
        appFishStartupInit(options?.appWrapperRoot, features.includes('ready')) ??
          buildFishStartupInit(features.includes('ready'))
      ],
      env: {},
      supportsReadyMarker: features.includes('ready')
    }
  }

  // Preserve plain fish argv by delivering integrations through its environment.
  // A no-config fish never loads the snippet, so skip resolving (and checking) any wrapper tree.
  const fishRoot =
    shellName === 'fish' && !fishArgsSkipConfig(options?.shellArgs ?? [])
      ? resolveSpawnWrapperRoot(options?.appWrapperRoot)
      : null
  if (fishRoot) {
    return {
      args: null,
      env: getFishXdgDataDirsLaunchEnv(fishRoot, options?.inheritedXdgDataDirs, options?.shellArgs),
      supportsReadyMarker: false
    }
  }

  return UNWRAPPED
}
