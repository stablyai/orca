import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, type Stats } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import {
  hasAppImagePathEnvironment,
  PACKAGE_TYPE_MARKER_MAX_BYTES,
  readPayloadMarker,
  resolveAppImageRuntimeIdentity
} from '../appimage/appimage-runtime-identity'
import {
  getAppImageCacheRootPath,
  isAppImageInstalledLauncherCurrent
} from '../appimage/appimage-extracted-root'
import {
  ensureAppImageStableLauncher,
  removeAppImageLegacyLiveEndpoint
} from '../appimage/appimage-stable-launcher'
import { writeFileAtomically } from '../../filesystem/atomic-file-publication'
import {
  getBundledLauncherPath,
  LINUX_CLI_COMMAND_NAME
} from '../packaged-assets/bundled-cli-launcher-path'
import { buildBareOrcaCliScript } from './linux-bare-orca-dispatcher'
import { quotePosixShellDoubleQuotedApostrophe } from '#shared/shell/launch/shell-argument-quoting'
import { LINUX_TERMINAL_SHIM_DIR } from '../installation/cli-install-constants'

type LinuxTerminalOrcaCliShimOptions = {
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
  const appImagePath = hasExplicitAppImagePath
    ? (options.appImagePath ?? null)
    : (resolveAppImageRuntimeIdentity({ resourcesPath })?.appImagePath ?? null)
  const hasUnverifiedAppImage =
    !hasExplicitAppImagePath && !appImagePath && hasAppImagePathEnvironment()
  // apt/dnf upgrade deb/rpm files in place while Orca runs, so an inherited APPIMAGE must not pin them.
  const packageType =
    hasUnverifiedAppImage && resourcesPath
      ? readPayloadMarker(
          resourcesPath,
          join(resourcesPath, 'package-type'),
          PACKAGE_TYPE_MARKER_MAX_BYTES
        )
      : null
  const isRootPackage = packageType === 'deb' || packageType === 'rpm'
  // An unverified APPIMAGE (file moved, or inherited from another app) still leaves the running app's launcher.
  if (appImagePath || (hasUnverifiedAppImage && !isRootPackage)) {
    return ensureAppImageShim(options, resourcesPath, appImagePath)
  }

  if (!resourcesPath) {
    return null
  }
  const launcherPath = getBundledLauncherPath('linux', resourcesPath)
  return launcherPath && existsSync(launcherPath)
    ? ensureShimForScript(options.userDataPath, buildBareOrcaCliScript(launcherPath))
    : null
}

function ensureAppImageShim(
  options: LinuxTerminalOrcaCliShimOptions,
  resourcesPath: string | null,
  appImagePath: string | null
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

  const stableLauncherPath = appImagePath ? ensureAppImageStableLauncher(cacheRootPath) : null
  if (
    appImagePath &&
    stableLauncherPath &&
    isAppImageInstalledLauncherCurrent({
      appImagePath,
      cacheRootPath
    })
  ) {
    return ensureShimForScript(options.userDataPath, buildBareOrcaCliScript(stableLauncherPath))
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
  printf 'Orca CLI is unavailable; reopen Orca or register the CLI again.\\n' >&2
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

// Delegating keeps the alias current even after a downgrade to a build that only rewrites `orca`.
const ALIAS_SCRIPT = '#!/usr/bin/env bash\nexec "${0%/*}/orca" "$@"\n'
// Per-process memo keeps steady-state spawns at one read and one chmod.
let verifiedAliasPath: string | null = null

function ensureShimForScript(userDataPath: string, script: string): string | null {
  const shimDir = join(userDataPath, LINUX_TERMINAL_SHIM_DIR)
  // Desktop launches advertise `orca-ide`; inside an AppImage that name is also the Electron binary.
  const aliasPath = join(shimDir, LINUX_CLI_COMMAND_NAME)
  const shims: [string, string][] = [
    [join(shimDir, 'orca'), script],
    [aliasPath, ALIAS_SCRIPT]
  ]
  try {
    for (const [shimPath, content] of shims) {
      if (shimPath === verifiedAliasPath) {
        continue
      }
      if (readShim(shimPath) !== content) {
        mkdirSync(shimDir, { recursive: true })
        // Bash reads scripts incrementally; an in-place rewrite can run a half-old, half-new shim.
        writeFileAtomically(shimPath, content, { mode: 0o755 })
        // A rewritten `orca` can mean the dir was recreated, so the alias needs a fresh check too.
        verifiedAliasPath = null
      }
      chmodSync(shimPath, 0o755)
    }
  } catch {
    return null
  }
  verifiedAliasPath = aliasPath
  return shimDir
}

function readShim(shimPath: string): string | null {
  try {
    return readFileSync(shimPath, 'utf8')
  } catch {
    return null
  }
}
