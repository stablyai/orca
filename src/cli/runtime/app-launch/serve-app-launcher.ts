import { accessSync, constants, lstatSync, readlinkSync, realpathSync, statSync } from 'node:fs'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { RuntimeClientError } from '../connection/types'
import { resolveLaunchUserDataPath } from '../profile/launch-user-data-path'
import { appImageEphemeralRootOf } from '../../../shared/desktop-distribution/appimage/appimage-ephemeral-root'
import { isRunnableCommand } from '../../../shared/shell/command-resolution/cli-fs-reads'

/** A remote server’s Node-based CLI cannot start a local app server. */
export function canStartOrcaServer(env: NodeJS.ProcessEnv): boolean {
  const override = env.ORCA_APP_EXECUTABLE
  return (
    (typeof override === 'string' && override.trim().length > 0) || env.ELECTRON_RUN_AS_NODE === '1'
  )
}

/** Linux installs the app's CLI as `orca-ide`: a bare `orca` there is often the screen reader. */
export function appCliName(platform: NodeJS.Platform): string {
  return platform === 'linux' ? 'orca-ide' : 'orca'
}

const NOT_AN_APP_CLI =
  "This `orca` command isn't running from an installed Orca app. On a host Orca reaches over SSH, it belongs to that connection's server and can't start one of its own."

export function serverOnlyServeMessage(platform: NodeJS.Platform): string {
  return `${NOT_AN_APP_CLI} Install the Orca app on this machine and run \`${appCliName(platform)} serve\` from a plain login shell, or set ORCA_APP_EXECUTABLE to the Orca app executable.`
}

function serverOnlyServiceInstallMessage(platform: NodeJS.Platform): string {
  const name = appCliName(platform)
  return `Could not find the installed Orca app's \`${name}\` command on PATH. ${NOT_AN_APP_CLI} Install the Orca app on this machine, then run \`${name} serve service install\` from a plain login shell so the service uses the app's own profile, or pass --command <absolute path to the app's ${name}>.`
}

function isVersionScopedDir(dir: string, userData: string): boolean {
  const inside = relative(userData, dir)
  return (
    inside === '' ||
    (!inside.startsWith('..') && !isAbsolute(inside)) ||
    dir.includes('orcad-artifacts') ||
    appImageEphemeralRootOf(dir) !== null
  )
}

/** PATH for a persisted service: entries tied to one Orca version or AppImage launch are gone by its next start. */
export function resolveServicePath(env: NodeJS.ProcessEnv): string {
  const userData = resolveLaunchUserDataPath(env)
  const durable = (env.PATH ?? '')
    .split(delimiter)
    .filter((dir) => isAbsolute(dir) && !isVersionScopedDir(dir, userData))
  return durable.length > 0 ? durable.join(delimiter) : '/usr/bin:/bin'
}

/** The stable launcher on PATH: a version-specific executable would vanish with the next update. */
export function resolveServiceCommand(
  explicit: string | null,
  deps: { platform: NodeJS.Platform; env: NodeJS.ProcessEnv }
): string {
  const isExecutable = (path: string): boolean => isRunnableCommand(deps.platform, path)
  const userData = resolveLaunchUserDataPath(deps.env)
  if (explicit) {
    if (!isAbsolute(explicit) || !isExecutable(explicit)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--command must be an absolute path to an executable file: ${explicit}`
      )
    }
    if (isVersionScopedDir(dirname(explicit), userData)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--command points at a launcher tied to one Orca version, which the next update replaces: ${explicit}. Pass the installed Orca app's \`${appCliName(deps.platform)}\` instead.`
      )
    }
    return explicit
  }
  const name = appCliName(deps.platform)
  for (const dir of (deps.env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    // Profile and AppImage launchers point at files that disappear with an update.
    if (!isVersionScopedDir(dir, userData) && isExecutable(join(dir, name))) {
      return join(dir, name)
    }
  }
  throw new RuntimeClientError(
    'cli_not_found',
    canStartOrcaServer(deps.env)
      ? `Could not find the \`${name}\` command on PATH. Install it from Orca Settings, or pass --command <absolute path>.`
      : serverOnlyServiceInstallMessage(deps.platform)
  )
}

export type ServeServiceLaunch = {
  command: string
  commandArgs?: readonly string[]
  extraEnv?: Readonly<Record<string, string>>
}

const MAX_SYMLINK_HOPS = 40

function isReadableFile(candidate: string): boolean {
  try {
    if (!statSync(candidate).isFile()) {
      return false
    }
    accessSync(candidate, constants.R_OK)
    return true
  } catch {
    return false
  }
}

function isAppBundleSegment(segment: string): boolean {
  return segment.endsWith('.app') && segment.length > '.app'.length
}

function packagedDarwinAppPathOf(candidate: string): string | null {
  if (basename(candidate) !== 'orca') {
    return null
  }
  const binDir = dirname(candidate)
  const resourcesDir = dirname(binDir)
  const contentsDir = dirname(resourcesDir)
  const appPath = dirname(contentsDir)
  if (
    basename(binDir) !== 'bin' ||
    basename(resourcesDir) !== 'Resources' ||
    basename(contentsDir) !== 'Contents' ||
    !isAppBundleSegment(basename(appPath))
  ) {
    return null
  }
  return appPath
}

function resolvePackagedDarwinAppViaParentLinks(command: string): string | null {
  let current = resolve(command)
  const visited = new Set<string>([current])
  let hops = 0
  while (hops < MAX_SYMLINK_HOPS) {
    const segments = current.split('/').filter((segment) => segment.length > 0)
    let prefix = '/'
    let expanded = false
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index]
      const next = join(prefix, segment)
      if (isAppBundleSegment(segment)) {
        prefix = next
        continue
      }
      let isSymlink = false
      try {
        isSymlink = lstatSync(next).isSymbolicLink()
      } catch {
        return null
      }
      if (!isSymlink) {
        prefix = next
        continue
      }
      let target: string
      try {
        target = resolve(dirname(next), readlinkSync(next))
      } catch {
        return null
      }
      const candidate = join(target, ...segments.slice(index + 1))
      const matched = packagedDarwinAppPathOf(candidate)
      if (matched) {
        return matched
      }
      if (visited.has(candidate)) {
        return null
      }
      visited.add(candidate)
      current = candidate
      hops += 1
      expanded = true
      break
    }
    if (!expanded) {
      return packagedDarwinAppPathOf(current)
    }
  }
  return null
}

function resolvePackagedDarwinAppPath(command: string): string | null {
  let current = resolve(command)
  const visited = new Set<string>()
  for (let hop = 0; hop <= MAX_SYMLINK_HOPS; hop += 1) {
    const matched = packagedDarwinAppPathOf(current)
    if (matched) {
      return matched
    }
    if (visited.has(current)) {
      break
    }
    visited.add(current)
    let isSymlink = false
    try {
      isSymlink = lstatSync(current).isSymbolicLink()
    } catch {
      break
    }
    if (!isSymlink) {
      break
    }
    try {
      current = resolve(dirname(current), readlinkSync(current))
    } catch {
      break
    }
  }
  return resolvePackagedDarwinAppViaParentLinks(command)
}

function tryRealpath(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

function isVersionScopedPath(dir: string, userData: string): boolean {
  const realDir = tryRealpath(dir)
  const realUserData = tryRealpath(userData)
  const dirs = realDir && realDir !== dir ? [dir, realDir] : [dir]
  const roots = realUserData && realUserData !== userData ? [userData, realUserData] : [userData]
  return dirs.some((candidate) => roots.some((root) => isVersionScopedDir(candidate, root)))
}

/** Unwrap packaged macOS `.app` launchers so launchd attributes TCC to the signed Orca binary. */
export function resolveServiceLaunch(
  explicit: string | null,
  deps: { platform: NodeJS.Platform; env: NodeJS.ProcessEnv }
): ServeServiceLaunch {
  const command = resolveServiceCommand(explicit, deps)
  if (deps.platform !== 'darwin') {
    return { command }
  }
  const appPath = resolvePackagedDarwinAppPath(command)
  if (!appPath || isVersionScopedPath(appPath, resolveLaunchUserDataPath(deps.env))) {
    return { command }
  }
  const electronPath = join(appPath, 'Contents', 'MacOS', 'Orca')
  const cliEntryPath = join(
    appPath,
    'Contents',
    'Resources',
    'app.asar.unpacked',
    'out',
    'cli',
    'index.js'
  )
  if (!isRunnableCommand('darwin', electronPath) || !isReadableFile(cliEntryPath)) {
    return { command }
  }
  return {
    command,
    commandArgs: [electronPath, cliEntryPath],
    extraEnv: { ELECTRON_RUN_AS_NODE: '1' }
  }
}
