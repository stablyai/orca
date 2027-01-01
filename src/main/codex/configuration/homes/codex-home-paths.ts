import { randomUUID } from 'node:crypto'
import {
  constants,
  copyFileSync,
  cpSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  unlinkSync
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { renameFileWithWindowsRetry } from '#shared/file-write/windows-retry-file-operations'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { removeTreeKeepingLinkTargetsSync } from '#shared/file-write/windows-transient-lock-removal'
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
  CODEX_GLOBAL_INSTRUCTIONS_ENTRIES,
  CODEX_GLOBAL_INSTRUCTIONS_ENTRY,
  CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY,
  CODEX_SKILLS_ENTRY,
  CODEX_SYSTEM_RESOURCE_ENTRIES,
  CODEX_SYSTEM_SKILLS_DIR,
  getSystemCodexHomePath,
  getUserCodexHomeOverride,
  isCodexGlobalInstructionsEntry,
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
  for (const entryName of CODEX_SYSTEM_RESOURCE_ENTRIES) {
    linkSystemCodexResource(systemHomePath, targetHome, entryName)
  }
  let hasOwnInstructions = false
  let fallback: GlobalInstructionsSourceResolution = { kind: 'home', homePath: systemHomePath }
  for (const entryName of CODEX_GLOBAL_INSTRUCTIONS_ENTRIES) {
    const resolution = resolveGlobalInstructionsHome(systemHomePath, entryName, fallback)
    if (resolution.kind === 'skip') {
      fallback = resolution
      continue
    }
    const isAccountOwned = linkSystemCodexResource(resolution.homePath, targetHome, entryName, {
      recordLink:
        entryName === CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY ||
        resolution.homePath !== systemHomePath,
      sourceAbsent: resolution.kind === 'absent' || hasOwnInstructions,
      mirrored: readCopiedResourceMarker(targetHome, entryName) ?? {
        sourcePath: join(systemHomePath, entryName)
      }
    })
    // Codex reads AGENTS.override.md first; a mirrored one must not hide an AGENTS.md the user chose.
    hasOwnInstructions ||= isAccountOwned
    fallback =
      resolution.kind === 'home' && resolution.isUserFile
        ? { kind: 'absent', homePath: resolution.homePath }
        : resolution
  }
  syncSystemCodexRulesIntoManagedHome(systemHomePath, targetHome)
}

type GlobalInstructionsSourceResolution =
  | { kind: 'home'; homePath: string; isUserFile?: boolean }
  | { kind: 'absent'; homePath: string }
  | { kind: 'skip' }

/** Where the user keeps `entryName`; skip when that cannot be read or told apart from an Orca home. */
function resolveGlobalInstructionsHome(
  systemHomePath: string,
  entryName: string,
  fallback: GlobalInstructionsSourceResolution
): GlobalInstructionsSourceResolution {
  const userHome = getUserCodexHomeOverride()
  if (!userHome) {
    return { kind: 'home', homePath: systemHomePath }
  }
  const resolveLinks = (path: string) => observe(() => realpathSync.native(path))
  const realHome = resolveLinks(userHome)
  const realFile = resolveLinks(join(userHome, entryName))
  const realSystemFile = resolveLinks(join(systemHomePath, entryName))
  if (realFile.kind !== 'present' || realHome.kind !== 'present') {
    return realFile.kind === 'absent' ? fallback : { kind: 'skip' }
  }
  // The file can itself be a link into an account, so its own folder is checked too.
  const folders = [realHome.value, dirname(realFile.value)]
  const markers = folders.flatMap((folder) =>
    [MANAGED_HOME_MARKER, LINKED_MANAGED_HOME_MARKER].map(
      (name) => observe(() => lstatSync(join(folder, name))).kind
    )
  )
  const instructions = observeResolvedPathEntry(realFile.value)
  const isOrcaHome = folders.some(isOrcaCodexHome) || markers.includes('present')
  // Reaching the system file through a direct link honors the user's choice without self-linking.
  if (realSystemFile.kind === 'present' && realSystemFile.value === realFile.value) {
    return { kind: 'home', homePath: systemHomePath, isUserFile: !isOrcaHome }
  }
  if (isOrcaHome || (instructions.kind === 'present' && !instructions.value.isFile())) {
    return fallback
  }
  return [instructions.kind, ...markers].includes('indeterminate')
    ? { kind: 'skip' }
    : { kind: 'home', homePath: userHome, isUserFile: true }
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
  let hasOwnInstructions = false
  for (const entryName of CODEX_GLOBAL_INSTRUCTIONS_ENTRIES) {
    const isAccountOwned = linkSystemCodexResource(systemHomePath, managedHomePath, entryName, {
      preferCopy: true,
      sourceAbsent: hasOwnInstructions
    })
    hasOwnInstructions ||= isAccountOwned
  }
}

/** Returns true when the entry there is the account's own, so Orca left it alone. */
function linkSystemCodexResource(
  systemHomePath: string,
  managedHomePath: string,
  entryName: string,
  {
    preferCopy = false,
    recordLink = false,
    sourceAbsent = false,
    mirrored = { sourcePath: join(systemHomePath, entryName) }
  }: {
    preferCopy?: boolean
    recordLink?: boolean
    sourceAbsent?: boolean
    mirrored?: CopiedResourceMarker
  } = {}
): boolean {
  const sourcePath = join(systemHomePath, entryName)
  const targetPath = join(managedHomePath, entryName)
  // Distinguish unreadable sources from absent ones before deleting a managed copy.
  const sourceObservation = sourceAbsent ? null : observeResolvedPathEntry(sourcePath)
  if (sourceObservation?.kind === 'indeterminate') {
    return false
  }
  const isUsable =
    sourceObservation?.kind === 'present' &&
    (!isCodexGlobalInstructionsEntry(entryName) || sourceObservation.value.isFile())
  const isSameSource = isSameCopySource(mirrored.sourcePath, sourcePath)
  // An unreadable new source must not cost the account the instructions it already has.
  if (isUsable && !isSameSource && observeAgentStateFile(sourcePath).kind !== 'present') {
    return false
  }
  if (!isUsable && sourceObservation?.kind === 'present') {
    console.warn('[codex-home] Ignoring non-file system Codex resource:', entryName)
  }

  const targetObservation = observe(() => lstatSync(targetPath))
  // Read last: a second launch may have linked the entry since the lstat.
  const targetLink = observe(() => readlinkSync(targetPath))
  if (isUsable && !preferCopy && isLinkTo(targetLink, sourcePath)) {
    // A second launch may have just recorded this override link.
    if (
      entryName !== CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY &&
      (!mirrored.isLink || !isSameSource)
    ) {
      clearCopiedResourceMarker(managedHomePath, entryName)
    }
    return false
  }
  // Unreadable targets must not enter the copier's removal path.
  if (
    targetObservation.kind === 'indeterminate' ||
    (targetObservation.kind === 'absent' && !isUsable)
  ) {
    return false
  }
  if (isOrcaLink(targetLink, entryName, mirrored)) {
    if (!removeSymlinkEntry(targetPath)) {
      return false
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
      return true
    }
    try {
      if (!discardResourceCopy(targetPath, ownedCopy, isUsable ? sourcePath : null)) {
        return false
      }
    } catch (error) {
      if (ownedCopy) {
        throw error
      }
      // Best-effort: a locked or concurrently rewritten .system must not block the Codex launch.
      console.warn('[codex-home] Failed to replace Codex system skills folder:', targetPath, error)
      return false
    }
  }
  clearCopiedResourceMarker(managedHomePath, entryName)
  if (!isUsable) {
    return false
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
      return false
    } catch (error) {
      if (isAlreadyPresentError(error) && entryName !== CODEX_GLOBAL_INSTRUCTIONS_ENTRY) {
        // Another launch is setting this folder up, or an account AGENTS.override.md appeared concurrently.
        return false
      }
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
  return false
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

function isAlreadyPresentError(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'EEXIST' || error.code === 'EISDIR')
  )
}

function copyFileExclusively(sourcePath: string, targetPath: string): void {
  copyFileSync(sourcePath, targetPath, constants.COPYFILE_EXCL)
}

function copySystemCodexResourceAsOwnedFallback(
  sourcePath: string,
  targetPath: string,
  managedHomePath: string,
  entryName: string,
  symlinkError?: unknown
): void {
  const isInstructions = isCodexGlobalInstructionsEntry(entryName)
  const isOverride = entryName === CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY
  // Renamed into place once marked: a crash that left it unmarked would freeze it as the user's own.
  // For AGENTS.override.md, snapshot to a unique temp path, mark from it, then publish targetPath exclusively.
  const copyPath = isOverride
    ? `${targetPath}.orca-copy-${randomUUID()}.tmp`
    : isInstructions
      ? `${targetPath}.orca-copy.tmp`
      : targetPath
  let shouldCleanupCopyPath = isOverride
  try {
    if (!isOverride) {
      removeUnderOwnName(copyPath)
    }
    cpSync(sourcePath, copyPath, {
      recursive: true,
      force: false,
      errorOnExist: true,
      // Materialize symlinked instructions: WSL cannot use a copied host-side link.
      dereference: isInstructions
    })
    const contents = isInstructions ? readFileSync(copyPath) : undefined
    markCopiedResource(managedHomePath, entryName, sourcePath, { contents })
    if (isOverride) {
      copyFileExclusively(copyPath, targetPath)
    } else if (copyPath !== targetPath) {
      renameFileWithWindowsRetry(copyPath, targetPath)
    }
  } catch (copyError) {
    if (!isOverride) {
      // Roll back unmarked copies; later sync cannot safely refresh or remove them.
      shouldCleanupCopyPath = true
    }
    if (!isOverride || !isAlreadyPresentError(copyError)) {
      console.warn(
        '[codex-home] Failed to mirror system Codex resource:',
        entryName,
        symlinkError ?? copyError
      )
    }
  } finally {
    if (shouldCleanupCopyPath) {
      try {
        removeUnderOwnName(copyPath)
      } catch (cleanupError) {
        console.warn(
          '[codex-home] Failed to remove incomplete resource copy:',
          entryName,
          cleanupError
        )
      }
    }
  }
}

/**
 * Renames before deleting: another launch may put a link to the user's folder at `path` meanwhile. That
 * folder holds the same names, so a delete still working at `path` would remove them there.
 */
function removeUnderOwnName(path: string, shouldDelete?: (ownPath: string) => boolean): boolean {
  const ownPath = `${path}.orca-discarded-${randomUUID()}`
  try {
    renameFileWithWindowsRetry(path, ownPath)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return true
    }
    throw error
  }
  let restored = false
  if (shouldDelete && !shouldDelete(ownPath)) {
    try {
      copyFileExclusively(ownPath, path)
    } catch (restoreError) {
      console.warn('[codex-home] Preserved modified Codex override copy:', ownPath, restoreError)
      return false
    }
    restored = true
  }
  try {
    removeTreeKeepingLinkTargetsSync(ownPath)
  } catch (cleanupError) {
    if (!restored) {
      throw cleanupError
    }
    console.warn(
      '[codex-home] Failed to remove restored Codex override copy:',
      ownPath,
      cleanupError
    )
  }
  return !restored
}

/** Returns false when the copy stays: it matches `replacementPath` or cannot be read. */
function discardResourceCopy(
  targetPath: string,
  ownedCopy: CopiedResourceMarker | null,
  replacementPath: string | null
): boolean {
  const entryName = basename(targetPath)
  const readBytes = (path: string): Buffer => readFileSync(path)
  let verifyMovedOverride: ((ownPath: string) => boolean) | undefined
  if (ownedCopy && isCodexGlobalInstructionsEntry(entryName)) {
    const contents = observe(() => {
      const paths = replacementPath ? [targetPath, replacementPath] : [targetPath]
      const [copy, replacement] = paths.map(readBytes)
      return { copy, replacement }
    })
    if (contents.kind !== 'present' || !contents.value.copy) {
      return false
    }
    const { copy, replacement } = contents.value
    // Avoid rewriting unchanged instructions across UNC on every WSL launch.
    if (replacement && copy.equals(replacement)) {
      return false
    }
    if (mayHoldUserEdits(ownedCopy, copy)) {
      // Never overwrite, rename, or delete a locally-modified account AGENTS.override.md.
      if (entryName === CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY) {
        return false
      }
      const backupPath = `${targetPath}.orca-backup`
      renameSync(targetPath, backupPath)
      console.warn('[codex-home] Backed up edited Codex instructions:', backupPath)
      return true
    }
    if (entryName === CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY) {
      verifyMovedOverride = (ownPath) => {
        const moved = observe(() => {
          const bytes = readBytes(ownPath)
          // Another launch's link reads as the source; restoring it as a file would freeze it.
          return (
            !mayHoldUserEdits(ownedCopy, bytes) ||
            (replacementPath !== null && bytes.equals(readBytes(replacementPath)))
          )
        })
        return moved.kind === 'present' && moved.value
      }
    }
  }
  return removeUnderOwnName(targetPath, verifyMovedOverride)
}

type LinkObservation = ReturnType<typeof observe<string>>

function isLinkTo(link: LinkObservation, sourcePath: string): boolean {
  return link.kind === 'present' && linkTargetsMatch(link.value, sourcePath)
}

function isOrcaLink(
  link: LinkObservation,
  entryName: string,
  mirrored: CopiedResourceMarker
): boolean {
  // Orca records every override link it makes, so an unrecorded one is the user's.
  const isRecorded =
    entryName !== CODEX_GLOBAL_INSTRUCTIONS_OVERRIDE_ENTRY || mirrored.isLink === true
  return isRecorded && isLinkTo(link, mirrored.sourcePath)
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
