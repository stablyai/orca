import {
  cpSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import * as homeMatch from './codex-home-link-target-match'
import {
  clearCopiedResourceMarker,
  isOwnedFallbackCopyForSource,
  markCopiedResource,
  targetIsOwnedFallbackCopy
} from './codex-managed-home-resource-copy-marker'
import { syncSystemCodexRulesIntoManagedHome } from './codex-managed-home-rules'
import { observe, observeResolvedPathEntry } from '../codex-path-observation'

const CODEX_GLOBAL_INSTRUCTIONS_ENTRY = 'AGENTS.md'

// The Codex app installs these under ~/.codex; Codex rejects them from any other home.
export const CODEX_BUNDLED_MARKETPLACES_ENTRY = join('.tmp', 'bundled-marketplaces')
export const CODEX_BUNDLED_MARKETPLACE_NAMES = ['openai-bundled', 'openai-bundled-alpha'] as const

const CODEX_SKILLS_ENTRY = 'skills'
const CODEX_SYSTEM_SKILLS_DIR = '.system'

const CODEX_SYSTEM_RESOURCE_ENTRIES = [
  CODEX_SKILLS_ENTRY,
  'hooks',
  'plugins',
  'plugin-state',
  'profile-v2',
  'themes',
  'prompts',
  CODEX_BUNDLED_MARKETPLACES_ENTRY,
  CODEX_GLOBAL_INSTRUCTIONS_ENTRY
] as const

export function getSystemCodexHomePath(): string {
  return getImplicitCodexHomePath()
}

export function getImplicitCodexHomePath(): string {
  return join(homedir(), '.codex')
}

/** Path only; use when a read-only caller must not materialize the mirror. */
export function resolveOrcaManagedCodexHomePath(): string {
  return join(getOrcaUserDataPath(), 'codex-runtime-home', 'home')
}

export function getOrcaManagedCodexHomePath(): string {
  const managedHomePath = resolveOrcaManagedCodexHomePath()
  mkdirSync(managedHomePath, { recursive: true })
  return managedHomePath
}

/** Config files an Orca-launched local Codex reads trust from, in the hook installer's lock order. */
export function getLocalCodexTrustConfigFiles(
  agentHome: string,
  launchCodexHome?: string | null
): string[] {
  const files = [
    join(getOrcaManagedCodexHomePath(), 'config.toml'),
    // Managed accounts launch on their own CODEX_HOME, the only config that launch reads (#27235).
    ...(launchCodexHome ? [join(launchCodexHome, 'config.toml')] : []),
    join(agentHome, '.codex', 'config.toml')
  ]
  return [...new Set(files)]
}

export function getCodexSessionBackfillStateDirPath(): string {
  return join(getOrcaUserDataPath(), 'codex-session-backfill')
}

export function getOrcaUserDataPath(): string {
  if (process.env.ORCA_USER_DATA_PATH) {
    return process.env.ORCA_USER_DATA_PATH
  }
  // Offline CLI hooks run outside Electron and must resolve the same userData path.
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'orca')
  }
  if (process.platform === 'win32') {
    return join(process.env.APPDATA?.trim() || join(homedir(), 'AppData', 'Roaming'), 'orca')
  }
  const xdgConfigHome = process.env.XDG_CONFIG_HOME
  return join(xdgConfigHome?.trim() ? xdgConfigHome : join(homedir(), '.config'), 'orca')
}

export async function syncSystemCodexResourcesIntoManagedHome(
  managedHomePath?: string,
  systemHomePath: string = getSystemCodexHomePath()
): Promise<void> {
  const targetHome = managedHomePath ?? getOrcaManagedCodexHomePath()
  const resolvedHomes = await homeMatch.resolveDirectoryPair(systemHomePath, targetHome)
  if (homeMatch.isTargetInsideOrSameAsSourcePair(resolvedHomes)) {
    return
  }
  for (const entryName of CODEX_SYSTEM_RESOURCE_ENTRIES) {
    await linkSystemCodexResource(systemHomePath, targetHome, entryName, { resolvedHomes })
  }
  syncSystemCodexRulesIntoManagedHome(systemHomePath, targetHome)
}

export async function syncCodexGlobalInstructionsIntoManagedHome(homes: {
  systemHomePath: string
  managedHomePath: string
}): Promise<void> {
  const { systemHomePath: src, managedHomePath: dst } = homes
  const resolvedHomes = await homeMatch.resolveDirectoryPair(src, dst)
  if (homeMatch.isTargetInsideOrSameAsSourcePair(resolvedHomes)) {
    return
  }
  mkdirSync(dst, { recursive: true })
  // WSL cannot resolve host-side UNC symlink targets; copy instructions into its runtime home.
  const opts = { preferCopy: true, resolvedHomes }
  await linkSystemCodexResource(src, dst, CODEX_GLOBAL_INSTRUCTIONS_ENTRY, opts)
}

export async function linkSystemCodexResource(
  systemHomePath: string,
  managedHomePath: string,
  entryName: string,
  options?: { preferCopy?: boolean; resolvedHomes?: homeMatch.ResolvedDirectoryPair }
): Promise<void> {
  const { preferCopy = false, resolvedHomes: homes } = options ?? {}
  const resolvedHomes =
    homes ?? (await homeMatch.resolveDirectoryPair(systemHomePath, managedHomePath))
  if (!(await homeMatch.canMutateManagedResourceSlot(resolvedHomes, managedHomePath, entryName))) {
    return
  }
  const sourcePath = join(systemHomePath, entryName)
  const targetPath = join(managedHomePath, entryName)
  // Distinguish unreadable sources from absent ones before deleting a managed copy.
  const sourceObservation = observeResolvedPathEntry(sourcePath)
  if (sourceObservation.kind === 'indeterminate') {
    return
  }
  if (sourceObservation.kind === 'absent') {
    removeCopiedResourceIfOwned(targetPath, managedHomePath, entryName)
    return
  }
  if (entryName === CODEX_GLOBAL_INSTRUCTIONS_ENTRY && !sourceObservation.value.isFile()) {
    removeCopiedResourceIfOwned(targetPath, managedHomePath, entryName)
    console.warn('[codex-home] Ignoring non-file system Codex resource:', entryName)
    return
  }

  // Unreadable targets must not enter the copier's removal path.
  const targetObservation = observe(() => lstatSync(targetPath))
  if (targetObservation.kind === 'indeterminate') {
    return
  }
  if (targetObservation.kind === 'present' && targetObservation.value.isSymbolicLink()) {
    const currentTarget = observe(() => readlinkSync(targetPath))
    if (
      currentTarget.kind === 'present' &&
      homeMatch.linkTargetsMatch(currentTarget.value, sourcePath, targetPath) &&
      !preferCopy
    ) {
      clearCopiedResourceMarker(managedHomePath, entryName)
      return
    }
    if (!removeSymlinkEntry(targetPath)) {
      return
    }
    clearCopiedResourceMarker(managedHomePath, entryName)
  } else if (targetObservation.kind === 'present') {
    const isOwnedFallbackCopy = targetIsOwnedFallbackCopy(targetPath, managedHomePath, entryName)
    const isReplaceable =
      isOwnedFallbackCopy ||
      (entryName === CODEX_SKILLS_ENTRY &&
        targetObservation.value.isDirectory() &&
        holdsOnlyCodexSystemSkills(targetPath))
    if (!isReplaceable) {
      return
    }
    // Avoid rewriting unchanged instructions across UNC on every WSL launch.
    if (entryName === CODEX_GLOBAL_INSTRUCTIONS_ENTRY) {
      const contentsMatch = copiedFileContentsMatch(sourcePath, targetPath)
      if (contentsMatch === 'indeterminate') {
        // Failed comparisons must preserve the potentially only readable copy.
        return
      }
      if (contentsMatch === 'match') {
        if (await isOwnedFallbackCopyForSource(managedHomePath, entryName, sourcePath)) {
          return
        }
        if (preferCopy) {
          markCopiedResource(managedHomePath, entryName, sourcePath)
          return
        }
      }
    }
    try {
      rmSync(targetPath, { recursive: true, force: true })
    } catch (error) {
      if (isOwnedFallbackCopy) {
        throw error
      }
      // Best-effort: a locked or concurrently rewritten .system must not block the Codex launch.
      console.warn('[codex-home] Failed to replace Codex system skills folder:', targetPath, error)
      return
    }
  }

  mkdirSync(dirname(targetPath), { recursive: true })
  if (preferCopy) {
    copySystemCodexResourceAsOwnedFallback(sourcePath, targetPath, managedHomePath, entryName)
    return
  }

  try {
    const sourceStat = lstatSync(sourcePath)
    symlinkSync(
      sourcePath,
      targetPath,
      sourceStat.isDirectory() && process.platform === 'win32' ? 'junction' : undefined
    )
    clearCopiedResourceMarker(managedHomePath, entryName)
  } catch (error) {
    // Windows may reject file symlinks; mark fallback copies so sync never replaces user-owned resources.
    copySystemCodexResourceAsOwnedFallback(
      sourcePath,
      targetPath,
      managedHomePath,
      entryName,
      error
    )
  }
}

// `codex login` installs its regenerable skills/.system into a new home before Orca links the user's skills.
function holdsOnlyCodexSystemSkills(skillsPath: string): boolean {
  const listing = observe(() => readdirSync(skillsPath, { withFileTypes: true }))
  if (listing.kind !== 'present' || listing.value.length !== 1) {
    return false
  }
  const [entry] = listing.value
  // Dirents report symlinks and junctions as links, so a linked .system is never removed.
  return entry.name === CODEX_SYSTEM_SKILLS_DIR && entry.isDirectory()
}

function copySystemCodexResourceAsOwnedFallback(
  sourcePath: string,
  targetPath: string,
  managedHomePath: string,
  entryName: string,
  symlinkError?: unknown
): void {
  try {
    rmSync(targetPath, { recursive: true, force: true })
    cpSync(sourcePath, targetPath, {
      recursive: true,
      force: false,
      errorOnExist: true,
      // Materialize symlinked instructions: WSL cannot use a copied host-side link.
      dereference: entryName === CODEX_GLOBAL_INSTRUCTIONS_ENTRY
    })
    markCopiedResource(managedHomePath, entryName, sourcePath)
  } catch (copyError) {
    // Roll back unmarked copies; later sync cannot safely refresh or remove them.
    try {
      rmSync(targetPath, { recursive: true, force: true })
    } catch (cleanupError) {
      console.warn(
        '[codex-home] Failed to remove incomplete resource copy:',
        entryName,
        cleanupError
      )
    }
    console.warn(
      '[codex-home] Failed to mirror system Codex resource:',
      entryName,
      symlinkError ?? copyError
    )
  }
}

function copiedFileContentsMatch(
  sourcePath: string,
  targetPath: string
): 'match' | 'different' | 'indeterminate' {
  try {
    // Compare regular files only; synchronous FIFO/device reads can block launch.
    if (!statSync(sourcePath).isFile() || !lstatSync(targetPath).isFile()) {
      return 'different'
    }
    return readFileSync(sourcePath).equals(readFileSync(targetPath)) ? 'match' : 'different'
  } catch {
    return 'indeterminate'
  }
}

function removeCopiedResourceIfOwned(
  targetPath: string,
  managedHomePath: string,
  entryName: string
): void {
  const existing = observe(() => lstatSync(targetPath))
  if (existing.kind === 'present' && existing.value.isSymbolicLink()) {
    if (removeSymlinkEntry(targetPath)) {
      clearCopiedResourceMarker(managedHomePath, entryName)
    }
    return
  }
  if (!targetIsOwnedFallbackCopy(targetPath, managedHomePath, entryName)) {
    return
  }
  rmSync(targetPath, { recursive: true, force: true })
  clearCopiedResourceMarker(managedHomePath, entryName)
}

function removeSymlinkEntry(targetPath: string): boolean {
  try {
    unlinkSync(targetPath)
    return true
  } catch {
    if (process.platform !== 'win32') {
      return false
    }
  }

  try {
    rmdirSync(targetPath)
    return true
  } catch {
    return false
  }
}
