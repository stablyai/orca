import {
  cpSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import {
  clearCopiedResourceMarker,
  isSameCopySource,
  markCopiedResource,
  mayHoldUserEdits,
  readCopiedResourceMarker,
  readFallbackCopyMarker,
  type CopiedResourceMarker
} from './codex-managed-home-resource-copy-marker'
import { linkTargetsMatch } from './codex-home-link-target'
import { syncSystemCodexRulesIntoManagedHome } from './codex-managed-home-rules'
import { observe, observeAgentStateFile, observeResolvedPathEntry } from '../codex-path-observation'
import {
  LINKED_MANAGED_HOME_MARKER,
  MANAGED_HOME_MARKER
} from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import {
  CODEX_GLOBAL_INSTRUCTIONS_ENTRY,
  CODEX_SKILLS_ENTRY,
  CODEX_SYSTEM_RESOURCE_ENTRIES,
  CODEX_SYSTEM_SKILLS_DIR,
  getSystemCodexHomePath,
  getUserCodexHomeOverride,
  isOrcaCodexHome,
  resolveOrcaManagedCodexHomePath
} from './codex-home-path-resolution'

export * from './codex-home-path-resolution'

export function getOrcaManagedCodexHomePath(): string {
  const managedHomePath = resolveOrcaManagedCodexHomePath()
  mkdirSync(managedHomePath, { recursive: true })
  return managedHomePath
}

export function syncSystemCodexResourcesIntoManagedHome(managedHomePath?: string): void {
  const targetHome = managedHomePath ?? getOrcaManagedCodexHomePath()
  const systemHomePath = getSystemCodexHomePath()
  const instructionsHome = resolveGlobalInstructionsHome(systemHomePath)
  for (const entryName of CODEX_SYSTEM_RESOURCE_ENTRIES) {
    const isInstructions = entryName === CODEX_GLOBAL_INSTRUCTIONS_ENTRY
    const sourceHome = isInstructions ? instructionsHome : systemHomePath
    if (sourceHome) {
      linkSystemCodexResource(sourceHome, targetHome, entryName, {
        recordLink: sourceHome !== systemHomePath,
        mirrored: isInstructions
          ? (readCopiedResourceMarker(targetHome, entryName) ?? {
              sourcePath: join(systemHomePath, entryName)
            })
          : undefined
      })
    }
  }
  syncSystemCodexRulesIntoManagedHome(systemHomePath, targetHome)
}

/** Where the user keeps AGENTS.md; null when that cannot be read or told apart from an Orca home. */
function resolveGlobalInstructionsHome(systemHomePath: string): string | null {
  const userHome = getUserCodexHomeOverride()
  if (!userHome) {
    return systemHomePath
  }
  const instructions = observeResolvedPathEntry(join(userHome, CODEX_GLOBAL_INSTRUCTIONS_ENTRY))
  const realHome = observe(() => realpathSync.native(userHome))
  const markers = [MANAGED_HOME_MARKER, LINKED_MANAGED_HOME_MARKER].map(
    (name) => observe(() => lstatSync(join(userHome, name))).kind
  )
  if (
    instructions.kind === 'absent' ||
    (instructions.kind === 'present' && !instructions.value.isFile()) ||
    (realHome.kind === 'present' && isOrcaCodexHome(realHome.value)) ||
    markers.includes('present')
  ) {
    return systemHomePath
  }
  return [instructions.kind, realHome.kind, ...markers].includes('indeterminate') ? null : userHome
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
  {
    preferCopy = false,
    recordLink = false,
    mirrored = { sourcePath: join(systemHomePath, entryName) }
  }: { preferCopy?: boolean; recordLink?: boolean; mirrored?: CopiedResourceMarker } = {}
): void {
  const sourcePath = join(systemHomePath, entryName)
  const targetPath = join(managedHomePath, entryName)
  // Distinguish unreadable sources from absent ones before deleting a managed copy.
  const sourceObservation = observeResolvedPathEntry(sourcePath)
  if (sourceObservation.kind === 'indeterminate') {
    return
  }
  const isUsable =
    sourceObservation.kind === 'present' &&
    (entryName !== CODEX_GLOBAL_INSTRUCTIONS_ENTRY || sourceObservation.value.isFile())
  const isSameSource = isSameCopySource(mirrored.sourcePath, sourcePath)
  // An unreadable new source must not cost the account the instructions it already has.
  if (isUsable && !isSameSource && observeAgentStateFile(sourcePath).kind !== 'present') {
    return
  }
  if (!isUsable && sourceObservation.kind === 'present') {
    console.warn('[codex-home] Ignoring non-file system Codex resource:', entryName)
  }

  if (isUsable && !preferCopy && targetPointsTo(targetPath, sourcePath)) {
    if (!mirrored.isLink || !isSameSource) {
      clearCopiedResourceMarker(managedHomePath, entryName)
    }
    return
  }
  // Unreadable targets must not enter the copier's removal path.
  const targetObservation = observe(() => lstatSync(targetPath))
  if (
    targetObservation.kind === 'indeterminate' ||
    (targetObservation.kind === 'absent' && !isUsable)
  ) {
    return
  }
  if (targetPointsTo(targetPath, mirrored.sourcePath)) {
    if (!removeSymlinkEntry(targetPath)) {
      return
    }
  } else if (targetObservation.kind === 'present') {
    const ownedCopy = readFallbackCopyMarker(
      targetPath,
      managedHomePath,
      entryName,
      mirrored.sourcePath
    )
    const isReplaceable =
      ownedCopy !== null ||
      (isUsable &&
        entryName === CODEX_SKILLS_ENTRY &&
        targetObservation.value.isDirectory() &&
        holdsOnlyCodexSystemSkills(targetPath))
    if (!isReplaceable) {
      return
    }
    try {
      if (!discardResourceCopy(targetPath, ownedCopy, isUsable ? sourcePath : null)) {
        return
      }
    } catch (error) {
      if (ownedCopy) {
        throw error
      }
      // Best-effort: a locked or concurrently rewritten .system must not block the Codex launch.
      console.warn('[codex-home] Failed to replace Codex system skills folder:', targetPath, error)
      return
    }
  }
  clearCopiedResourceMarker(managedHomePath, entryName)
  if (!isUsable) {
    return
  }

  mkdirSync(dirname(targetPath), { recursive: true })
  let symlinkError: unknown
  if (!preferCopy) {
    try {
      const sourceStat = lstatSync(sourcePath)
      // Record first: a link left without its record could never be retired.
      if (recordLink) {
        markCopiedResource(managedHomePath, entryName, sourcePath, { isLink: true })
      }
      symlinkSync(
        sourcePath,
        targetPath,
        sourceStat.isDirectory() && process.platform === 'win32' ? 'junction' : undefined
      )
      return
    } catch (error) {
      symlinkError = error
    }
  }
  // Windows may reject file symlinks; mark fallback copies so sync never replaces user-owned resources.
  copySystemCodexResourceAsOwnedFallback(
    sourcePath,
    targetPath,
    managedHomePath,
    entryName,
    symlinkError
  )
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
    const contents =
      entryName === CODEX_GLOBAL_INSTRUCTIONS_ENTRY ? readFileSync(targetPath) : undefined
    markCopiedResource(managedHomePath, entryName, sourcePath, { contents })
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

/** Returns false when the copy stays: it matches `replacementPath` or cannot be read. */
function discardResourceCopy(
  targetPath: string,
  ownedCopy: CopiedResourceMarker | null,
  replacementPath: string | null
): boolean {
  // Read regular files only; synchronous FIFO/device reads can block launch.
  const isInstructions = basename(targetPath) === CODEX_GLOBAL_INSTRUCTIONS_ENTRY
  if (ownedCopy && isInstructions && lstatSync(targetPath).isFile()) {
    const contents = observe(() => ({
      copy: readFileSync(targetPath),
      replacement: replacementPath && readFileSync(replacementPath)
    }))
    if (contents.kind !== 'present') {
      return false
    }
    const { copy, replacement } = contents.value
    // Avoid rewriting unchanged instructions across UNC on every WSL launch.
    if (replacement && copy.equals(replacement)) {
      return false
    }
    if (mayHoldUserEdits(ownedCopy, copy)) {
      const backupPath = `${targetPath}.orca-backup`
      renameSync(targetPath, backupPath)
      console.warn('[codex-home] Backed up edited Codex instructions:', backupPath)
      return true
    }
  }
  rmSync(targetPath, { recursive: true, force: true })
  return true
}

function targetPointsTo(targetPath: string, sourcePath: string): boolean {
  try {
    return (
      lstatSync(targetPath).isSymbolicLink() &&
      linkTargetsMatch(readlinkSync(targetPath), sourcePath)
    )
  } catch {
    return false
  }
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
