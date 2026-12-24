import {
  cpSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import {
  CODEX_GLOBAL_INSTRUCTIONS_ENTRY,
  CODEX_SKILLS_ENTRY,
  CODEX_SYSTEM_SKILLS_DIR,
  CODEX_SYSTEM_RESOURCE_ENTRIES,
  getOrcaUserDataPath,
  getSystemCodexHomePath,
  linkTargetsMatch,
  resolveOrcaManagedCodexHomePath
} from './codex-home-path-resolution'
import {
  clearCopiedResourceMarker,
  markCopiedResource,
  readCopiedResourceSourcePath,
  targetIsOwnedFallbackCopy
} from './codex-managed-home-resource-copy-marker'
import { syncSystemCodexRulesIntoManagedHome } from './codex-managed-home-rules'
import { matchesManagedCodexHomePath } from './codex-managed-home-path-matcher'
import { observe, observeResolvedPathEntry } from '../codex-path-observation'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { resolveAbsoluteDirOverride } from '../../../../shared/file-access/absolute-dir-override'

export {
  CODEX_BUNDLED_MARKETPLACES_ENTRY,
  CODEX_BUNDLED_MARKETPLACE_NAMES,
  getCodexSessionBackfillStateDirPath,
  getOrcaUserDataPath,
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from './codex-home-path-resolution'

export function getOrcaManagedCodexHomePath(): string {
  const managedHomePath = resolveOrcaManagedCodexHomePath()
  mkdirSync(managedHomePath, { recursive: true })
  return managedHomePath
}

/**
 * The config an Orca-launched local Codex reads trust from, then the ~/.codex one it is mirrored
 * from, in the hook installer's lock order.
 */
export function getLocalCodexTrustConfigFiles(
  agentHome: string,
  launchCodexHome?: string | null
): string[] {
  const systemHome = join(agentHome, '.codex')
  // A launch without an Orca-selected home runs on ~/.codex, never on the shared managed home.
  return [...new Set([launchCodexHome || systemHome, systemHome])].map((home) =>
    join(home, 'config.toml')
  )
}

/** Keep other resources on the system home while global instructions follow the user's override. */
export function syncSystemCodexResourcesIntoManagedHome(managedHomePath?: string): void {
  const targetHome = managedHomePath ?? getOrcaManagedCodexHomePath()
  const systemHomePath = getSystemCodexHomePath()
  const configuredHome = resolve(resolveAbsoluteDirOverride(process.env.CODEX_HOME, systemHomePath))
  const accountsRoot = join(getOrcaUserDataPath(), 'codex-accounts')
  // WSL may omit ORCA_CODEX_HOME, so inherited account homes also need an on-disk ownership check.
  const instructionsHome =
    configuredHome !== systemHomePath &&
    !matchesManagedCodexHomePath(configuredHome, targetHome, accountsRoot, (path) =>
      observe(() => realpathSync.native(path))
    ) &&
    observe(() => lstatSync(join(configuredHome, '.orca-managed-home'))).kind === 'absent'
      ? configuredHome
      : systemHomePath
  for (const entryName of CODEX_SYSTEM_RESOURCE_ENTRIES) {
    const isInstructions = entryName === CODEX_GLOBAL_INSTRUCTIONS_ENTRY
    linkSystemCodexResource(
      isInstructions ? instructionsHome : systemHomePath,
      targetHome,
      entryName,
      isInstructions
        ? {
            // Copies keep their source recorded, so a changed CODEX_HOME can retire the old one.
            preferCopy: instructionsHome !== systemHomePath,
            ownedSourcePath:
              readCopiedResourceSourcePath(targetHome, entryName) ?? join(systemHomePath, entryName)
          }
        : undefined
    )
  }
  syncSystemCodexRulesIntoManagedHome(systemHomePath, targetHome)
}

export function syncCodexGlobalInstructionsIntoManagedHome({
  systemHomePath,
  managedHomePath
}: {
  systemHomePath: string
  managedHomePath: string
}): void {
  mkdirSync(managedHomePath, { recursive: true })
  // WSL cannot resolve host-side UNC symlink targets; copy instructions into its runtime home.
  linkSystemCodexResource(systemHomePath, managedHomePath, CODEX_GLOBAL_INSTRUCTIONS_ENTRY, {
    preferCopy: true
  })
}

function linkSystemCodexResource(
  systemHomePath: string,
  managedHomePath: string,
  entryName: string,
  { preferCopy = false, ownedSourcePath }: { preferCopy?: boolean; ownedSourcePath?: string } = {}
): void {
  const sourcePath = join(systemHomePath, entryName)
  const targetPath = join(managedHomePath, entryName)
  // Distinguish unreadable sources from absent ones before deleting a managed copy.
  const sourceObservation = observeResolvedPathEntry(sourcePath)
  if (sourceObservation.kind === 'indeterminate') {
    return
  }
  const sourceIsUsable =
    sourceObservation.kind === 'present' &&
    (entryName !== CODEX_GLOBAL_INSTRUCTIONS_ENTRY || sourceObservation.value.isFile())
  if (!sourceIsUsable && sourceObservation.kind === 'present') {
    console.warn('[codex-home] Ignoring non-file system Codex resource:', entryName)
  }
  const target = observe(() => lstatSync(targetPath))
  if (target.kind === 'indeterminate') {
    return
  }
  if (target.kind === 'present') {
    const previousSource = ownedSourcePath ?? sourcePath
    const isLink = target.value.isSymbolicLink()
    const owned = isLink
      ? targetLinkPointsToSource(targetPath, previousSource)
      : targetIsOwnedFallbackCopy(targetPath, managedHomePath, entryName, previousSource)
    if (!sourceIsUsable) {
      if (!owned || (isLink && !removeSymlinkEntry(targetPath))) {
        return
      }
      if (!isLink) {
        rmSync(targetPath, { recursive: true, force: true })
      }
      clearCopiedResourceMarker(managedHomePath, entryName)
      return
    }
    if (owned && isLink && !preferCopy && previousSource === sourcePath) {
      clearCopiedResourceMarker(managedHomePath, entryName)
      return
    }
    if (entryName === CODEX_GLOBAL_INSTRUCTIONS_ENTRY) {
      if (!owned || (!isLink && !target.value.isFile())) {
        return
      }
      try {
        const contents = readFileSync(sourcePath)
        // Avoid rewriting unchanged instructions across UNC on every WSL launch.
        if (isLink || !contents.equals(readFileSync(targetPath))) {
          writeFileAtomically(targetPath, contents, { mode: 0o600 })
        }
        if (isLink || previousSource !== sourcePath) {
          markCopiedResource(managedHomePath, entryName, sourcePath)
        }
      } catch (error) {
        console.warn('[codex-home] Failed to refresh global instructions:', error)
      }
      return
    }
    const systemSkillsOnly =
      entryName === CODEX_SKILLS_ENTRY &&
      target.value.isDirectory() &&
      holdsOnlyCodexSystemSkills(targetPath)
    if (!owned && !systemSkillsOnly) {
      return
    }
    try {
      rmSync(targetPath, { recursive: true, force: true })
    } catch (error) {
      if (owned) {
        throw error
      }
      // Best-effort: a locked or concurrently rewritten .system must not block the Codex launch.
      console.warn('[codex-home] Failed to replace Codex system skills folder:', targetPath, error)
      return
    }
  }

  if (!sourceIsUsable) {
    return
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

function targetLinkPointsToSource(targetPath: string, sourcePath: string): boolean {
  const targetLink = observe(() => readlinkSync(targetPath))
  return targetLink.kind === 'present' && linkTargetsMatch(targetLink.value, sourcePath)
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
