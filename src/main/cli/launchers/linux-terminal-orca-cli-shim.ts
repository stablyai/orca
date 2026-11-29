import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, type Stats } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import {
  hasAppImagePathEnvironment,
  resolveAppImageRuntimeIdentity
} from '../../updater/linux-package/appimage-runtime-identity'
import {
  getAppImageCacheRootPath,
  isAppImageInstalledLauncherCurrent
} from '../appimage/appimage-extracted-root'
import {
  ensureAppImageStableLauncher,
  removeAppImageLegacyLiveEndpoint
} from '../appimage/appimage-stable-launcher'
import { writeFileAtomically } from '../../filesystem/atomic-file-publication'
import { getBundledLauncherPath } from '../packaged-assets/bundled-cli-launcher-path'
import { CLI_COMMAND_NAME } from '../../../shared/app-lifecycle/identity/product-identity'
import { buildBareOrcaCliScript } from './linux-bare-orca-dispatcher'
import { quotePosixShellDoubleQuotedApostrophe } from '../../../shared/shell/launch/shell-argument-quoting'

const SHIM_DIR_NAME = 'linux-orca-cli-shim'

export type LinuxTerminalOrcaCliShimOptions = {
  userDataPath: string
  /** Test seam — defaults to the packaged resources root. */
  resourcesPath?: string | null
  /** Trusted caller override; production requires the complete AppImage runtime identity. */
  appImagePath?: string | null
  /** Test seam — defaults to $XDG_CACHE_HOME/orca/appimage. */
  appImageCacheRootPath?: string
}

// Prepend only in managed PTYs so agents' bare `orca` calls reach the CLI instead of GNOME Orca.
export function ensureLinuxTerminalOrcaCliShimDir(
  options: LinuxTerminalOrcaCliShimOptions
): string | null {
  const resourcesPath =
    options.resourcesPath === undefined ? process.resourcesPath : options.resourcesPath
  const hasExplicitAppImagePath = Object.hasOwn(options, 'appImagePath')
  const runtimeIdentity = resolveAppImageRuntimeIdentity({ resourcesPath })
  if (!hasExplicitAppImagePath && hasAppImagePathEnvironment() && !runtimeIdentity) {
    return null
  }
  const appImagePath = hasExplicitAppImagePath
    ? (options.appImagePath ?? null)
    : (runtimeIdentity?.appImagePath ?? null)
  if (appImagePath) {
    return ensureAppImageShim(options, resourcesPath, appImagePath)
  }

  if (!resourcesPath) {
    return null
  }
  const launcherPath = getBundledLauncherPath('linux', resourcesPath)
  return launcherPath && existsSync(launcherPath)
    ? ensureShimForLauncher(options.userDataPath, launcherPath)
    : null
}

function ensureAppImageShim(
  options: LinuxTerminalOrcaCliShimOptions,
  resourcesPath: string | null,
  appImagePath: string
): string | null {
  if (!resourcesPath) {
    return null
  }
  const cacheRootPath = options.appImageCacheRootPath ?? getAppImageCacheRootPath()
  removeAppImageLegacyLiveEndpoint(cacheRootPath)

  const liveLauncherPath = getBundledLauncherPath('linux', resourcesPath)
  if (!liveLauncherPath || !existsSync(liveLauncherPath)) {
    return null
  }

  const stableLauncherPath = ensureAppImageStableLauncher(cacheRootPath)
  if (
    stableLauncherPath &&
    isAppImageInstalledLauncherCurrent({
      appImagePath,
      cacheRootPath
    })
  ) {
    return ensureShimForLauncher(options.userDataPath, stableLauncherPath)
  }

  const fence = captureAppImageRuntimeFence(liveLauncherPath)
  return fence
    ? ensureShimForScript(
        options.userDataPath,
        buildAppImageLiveLauncherScript(fence.launcherPath, fence)
      )
    : null
}

type AppImageRuntimeFence = {
  runtimeRoot: string
  runtimeIdentity: string
  launcherIdentity: string
  launcherPath: string
}

function captureAppImageRuntimeFence(launcherPath: string): AppImageRuntimeFence | null {
  if (process.platform !== 'linux') {
    return null
  }
  const resolvedLauncherPath = resolve(launcherPath)
  const runtimeRoot = dirname(dirname(dirname(resolvedLauncherPath)))
  const runtimeIdentity = readFileIdentity(runtimeRoot)
  const launcherIdentity = readFileIdentity(resolvedLauncherPath)
  return runtimeIdentity && launcherIdentity
    ? {
        runtimeRoot,
        runtimeIdentity,
        launcherIdentity,
        launcherPath: resolvedLauncherPath
      }
    : null
}

function readFileIdentity(path: string): string | null {
  try {
    const stats = statSync(path)
    return formatFileIdentity(stats)
  } catch {
    return null
  }
}

function formatFileIdentity(stats: Stats): string {
  return [
    stats.dev,
    stats.ino,
    stats.size,
    Math.floor(stats.mtimeMs / 1000),
    Math.floor(stats.ctimeMs / 1000)
  ].join(':')
}

function buildAppImageLiveLauncherScript(
  launcherPath: string,
  fence: AppImageRuntimeFence
): string {
  const runtimeRoot = quotePosixShellDoubleQuotedApostrophe(fence.runtimeRoot)
  const expectedRuntimeIdentity = quotePosixShellDoubleQuotedApostrophe(fence.runtimeIdentity)
  const expectedLauncherIdentity = quotePosixShellDoubleQuotedApostrophe(fence.launcherIdentity)
  const quotedLauncherPath = quotePosixShellDoubleQuotedApostrophe(launcherPath)
  return `#!/usr/bin/env bash
runtime_root=${runtimeRoot}
launcher=${quotedLauncherPath}
expected_runtime_identity=${expectedRuntimeIdentity}
expected_launcher_identity=${expectedLauncherIdentity}
fail() {
  printf 'Kairo CLI is unavailable; reopen Kairo or register the CLI again.\\n' >&2
  exit 1
}
runtime_identity="$(stat -Lc '%d:%i:%s:%Y:%Z' -- "$runtime_root" 2>/dev/null)" || fail
[[ "$runtime_identity" == "$expected_runtime_identity" ]] || fail
launcher_identity="$(stat -Lc '%d:%i:%s:%Y:%Z' -- "$launcher" 2>/dev/null)" || fail
[[ "$launcher_identity" == "$expected_launcher_identity" ]] || fail
[[ -f "$launcher" && -x "$launcher" ]] || fail
exec "$launcher" "$@"
`
}

function ensureShimForLauncher(userDataPath: string, launcherPath: string): string | null {
  const script = buildBareOrcaCliScript(launcherPath)

  return ensureShimForScript(userDataPath, script)
}

function ensureShimForScript(userDataPath: string, script: string): string | null {
  const shimDir = join(userDataPath, SHIM_DIR_NAME)
  const shimPath = join(shimDir, CLI_COMMAND_NAME)
  try {
    if (readShim(shimPath) !== script) {
      mkdirSync(shimDir, { recursive: true })
      // Bash reads scripts incrementally; an in-place rewrite can run a half-old, half-new shim.
      writeFileAtomically(shimPath, script, { mode: 0o755 })
    }
    chmodSync(shimPath, 0o755)
  } catch {
    return null
  }
  return shimDir
}

function readShim(shimPath: string): string | null {
  try {
    return readFileSync(shimPath, 'utf8')
  } catch {
    return null
  }
}
