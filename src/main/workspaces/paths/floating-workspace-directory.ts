import { constants as fsConstants } from 'node:fs'
import { access, mkdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { FloatingTerminalCwdRequest } from '../../../shared/ui-chrome/ui-chrome-types'
import {
  blockedWslDistroForPath,
  runAsWslUserAct,
  wslDistroForPath
} from '../../wsl/filesystem/wsl-unc-access-gate'
import { isWslDistroKnownUnregistered } from '../../wsl/discovery/wsl-distro-registration-check'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import type { Store } from '../../persistence/loading-store/store'
import { resolveFloatingWorkspacePath } from '../../persistence/restoring-sessions/floating-workspace-normalization'

type FloatingTerminalSettings = Pick<GlobalSettings, 'floatingTerminalTrustedCwds'>
type FloatingWorkspaceSettings = FloatingTerminalSettings &
  Partial<Pick<GlobalSettings, 'floatingTerminalCwd'>>

const FLOATING_WORKSPACE_DIRNAME = 'floating-workspace'

function resolveFloatingWorkspaceInput(input: string): string {
  // Headless runtime uses this path resolver without an Electron app.
  return resolveFloatingWorkspacePath(input, getAppEnvironment().getPath('home'))
}

async function canonicalizeAccessibleDirectory(dirPath: string): Promise<string | null> {
  try {
    const dirStats = await stat(dirPath)
    if (!dirStats.isDirectory()) {
      return null
    }
    await access(dirPath, fsConstants.R_OK | fsConstants.X_OK)
    return path.resolve(await realpath(dirPath))
  } catch {
    return null
  }
}

function getTrustedFloatingWorkspaceDirectories(settings: FloatingTerminalSettings): Set<string> {
  return new Set(
    (settings.floatingTerminalTrustedCwds ?? [])
      .map((trustedPath) => trustedPath.trim())
      .filter((trustedPath) => trustedPath.length > 0)
      .map(resolveFloatingWorkspaceInput)
  )
}

function isTrustedFloatingWorkspaceDirectory(
  canonicalDirPath: string,
  settings: FloatingTerminalSettings
): boolean {
  return getTrustedFloatingWorkspaceDirectories(settings).has(path.resolve(canonicalDirPath))
}

/** Default folder for floating Markdown documents. */
export function getDefaultFloatingWorkspacePath(): string {
  // Headless runtime uses this resolver too.
  return path.join(getAppEnvironment().getPath('userData'), FLOATING_WORKSPACE_DIRNAME)
}

type ResolvedHome = { home: string; real: string }

let resolvedHomeCache: ResolvedHome | null = null

/** Home as spelled and as resolved through any link (e.g. /home -> /var/home), resolved once per home. */
async function resolvedHome(): Promise<ResolvedHome> {
  const home = path.resolve(getAppEnvironment().getPath('home'))
  if (resolvedHomeCache?.home !== home) {
    let real = home
    try {
      real = path.resolve(await realpath(home))
    } catch {
      // An unreadable home keeps its spelled path.
    }
    resolvedHomeCache = { home, real }
  }
  return resolvedHomeCache
}

/** A folder above home (such as `/`) was never what trusting a cwd meant; home itself, trusted explicitly, is. */
function isAboveHomeDirectory(dir: string, { home: spelled, real }: ResolvedHome): boolean {
  const fold = (value: string): string =>
    process.platform === 'linux' ? value : value.toLowerCase()
  return [spelled, real].some((home) => {
    const rel = path.relative(fold(dir), fold(home))
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
  })
}

/** Roots the floating workspace owns for file access; an untrusted cwd, or one above home, adds none. */
export async function getFloatingWorkspaceFileRoots(store: {
  getSettings(): FloatingWorkspaceSettings
}): Promise<{
  extraRoots: string[]
  exactRoots: string[]
}> {
  // Read settings before awaiting so the roots match the settings at call time.
  const settings = store.getSettings()
  const configuredPath =
    typeof settings.floatingTerminalCwd === 'string' ? settings.floatingTerminalCwd.trim() : ''
  const extraRoots = [getDefaultFloatingWorkspacePath()]
  if (!configuredPath) {
    return { extraRoots, exactRoots: [] }
  }
  const home = await resolvedHome()
  // Canonical home: trust entries are canonical, so `~` must expand to the spelling they store.
  const cwd = resolveFloatingWorkspacePath(configuredPath, home.real)
  return {
    extraRoots,
    // Exact: trusted entries are canonical, so a trusted cwd later replaced by a link fails closed.
    exactRoots:
      isTrustedFloatingWorkspaceDirectory(cwd, settings) && !isAboveHomeDirectory(cwd, home)
        ? [cwd]
        : []
  }
}

export async function ensureDefaultFloatingWorkspacePath(): Promise<string> {
  const cwd = getDefaultFloatingWorkspacePath()
  await mkdir(cwd, { recursive: true })
  return cwd
}

/**
 * The folder, or null when it is gone. Restores ask too: a stopped distro's folder is taken as saved,
 * and only a user's start may start the distro to look. An uninstalled distro's folder is gone.
 */
async function canonicalFloatingDirectory(cwd: string, userAct: boolean): Promise<string | null> {
  const blocked = await blockedWslDistroForPath(cwd)
  if (!blocked) {
    return canonicalizeAccessibleDirectory(cwd)
  }
  if (blocked.state === 'offline') {
    return cwd
  }
  if (await isWslDistroKnownUnregistered(blocked.distro)) {
    return null
  }
  return userAct ? runAsWslUserAct(blocked.distro, () => canonicalizeAccessibleDirectory(cwd)) : cwd
}

export async function resolveFloatingTerminalCwd(
  store: { getSettings(): FloatingTerminalSettings },
  args?: FloatingTerminalCwdRequest,
  { userAct = false }: { userAct?: boolean } = {}
): Promise<string> {
  const configuredPath = typeof args?.path === 'string' ? args.path.trim() : ''
  if (!configuredPath) {
    return args?.requireTrusted === true
      ? ensureDefaultFloatingWorkspacePath()
      : resolveFloatingWorkspaceInput('~')
  }

  const cwd = resolveFloatingWorkspaceInput(configuredPath)
  const canonicalCwd = await canonicalFloatingDirectory(cwd, userAct)
  if (!canonicalCwd) {
    return ensureDefaultFloatingWorkspacePath()
  }

  // Only picker-approved directories may become terminal cwd.
  if (isTrustedFloatingWorkspaceDirectory(canonicalCwd, store.getSettings())) {
    return canonicalCwd
  }

  return args?.requireTrusted === true ? ensureDefaultFloatingWorkspacePath() : cwd
}

/**
 * The floating folder a new terminal starts in. One saved in a distro was handed out unchecked while
 * that distro was stopped, so it is checked here, where the terminal starts the distro anyway.
 */
export async function checkedFloatingTerminalStartCwd(
  settings: FloatingWorkspaceSettings,
  cwd: string,
  userAct: boolean
): Promise<string> {
  const configuredPath = settings.floatingTerminalCwd?.trim()
  if (
    !configuredPath ||
    !wslDistroForPath(cwd) ||
    resolveFloatingWorkspaceInput(configuredPath) !== cwd
  ) {
    return cwd
  }
  return resolveFloatingTerminalCwd(
    { getSettings: () => settings },
    { path: configuredPath },
    { userAct }
  )
}

/**
 * The folder a floating create asks for. The window sends the saved floating folder, which may be
 * unchecked; the create's own scope was checked just now, so it stands in for it.
 */
export function floatingCreateCwd(
  store: { getSettings(): FloatingWorkspaceSettings } | null | undefined,
  workspace: { id: string; path: string },
  cwd: string | undefined
): string | undefined {
  if (!store || !cwd || workspace.id !== FLOATING_TERMINAL_WORKTREE_ID) {
    return cwd
  }
  const configuredPath = store.getSettings().floatingTerminalCwd?.trim()
  return configuredPath && resolveFloatingWorkspaceInput(configuredPath) === cwd
    ? workspace.path
    : cwd
}

export async function trustFloatingWorkspaceDirectory(
  store: Pick<Store, 'getSettings' | 'updateSettings'>,
  dirPath: string
): Promise<boolean> {
  const resolvedDir = resolveFloatingWorkspaceInput(dirPath)
  const canonicalDir = await canonicalizeAccessibleDirectory(resolvedDir)
  if (!canonicalDir) {
    return false
  }
  // Why spelling only for existing entries: re-resolving them would re-point a trusted folder since swapped for a link.
  const trustedDirectories = getTrustedFloatingWorkspaceDirectories(store.getSettings())
  trustedDirectories.add(canonicalDir)
  store.updateSettings({
    floatingTerminalTrustedCwds: [...trustedDirectories]
  })
  return true
}

export async function sanitizeFloatingWorkspaceDirectorySetting(
  store: Store,
  dirPath: string
): Promise<string> {
  const trimmed = dirPath.trim()
  if (!trimmed) {
    return ''
  }
  if (trimmed === '~') {
    return '~'
  }
  const resolvedDir = resolveFloatingWorkspaceInput(trimmed)
  const canonicalDir = await canonicalizeAccessibleDirectory(resolvedDir)
  if (!canonicalDir || !isTrustedFloatingWorkspaceDirectory(canonicalDir, store.getSettings())) {
    return ''
  }
  return canonicalDir
}
