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
import { digestFileContent } from '../../../filesystem/file-content-observation'
import { codexHomeStateKey, codexRuntimeHomePath } from './codex-home-state'
import { getSystemCodexHomePath } from './codex-home-override'
import {
  assertInstructionMigration,
  clearCopiedResourceMarker,
  legacyResourceLinkMatches,
  linkTargetsMatch,
  markCopiedResource,
  readResourceMarker,
  resourceMarkerOwnsLink,
  targetIsOwnedFallbackCopy,
  type CodexResourceCopyPaths,
  type CodexResourceCopyOwnership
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

export { getSystemCodexHomePath }

/** Path only; use when a read-only caller must not materialize the mirror. */
export function resolveOrcaManagedCodexHomePath(): string {
  return codexRuntimeHomePath(getOrcaUserDataPath(), getSystemCodexHomePath())
}

export function getOrcaManagedCodexHomePath(): string {
  const managedHomePath = resolveOrcaManagedCodexHomePath()
  mkdirSync(managedHomePath, { recursive: true })
  return managedHomePath
}

/** Config files an Orca-launched local Codex reads trust from, in the hook installer's lock order. */
export function getLocalCodexTrustConfigFiles(
  agentHome: string,
  env: NodeJS.ProcessEnv,
  launchCodexHome?: string | null
): string[] {
  // Orca injects the selected account after pre-trust, overriding the child's environment.
  const home = launchCodexHome || getSystemCodexHomePath(agentHome, env)
  return [
    ...new Set([join(getOrcaManagedCodexHomePath(), 'config.toml'), join(home, 'config.toml')])
  ]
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

export function syncSystemCodexResourcesIntoManagedHome(
  managedHomePath?: string,
  systemHomePath = getSystemCodexHomePath(),
  previousSourceKey?: string
): void {
  const targetHome = managedHomePath ?? getOrcaManagedCodexHomePath()
  for (const entryName of CODEX_SYSTEM_RESOURCE_ENTRIES) {
    linkSystemCodexResource(systemHomePath, targetHome, entryName, { previousSourceKey })
  }
  syncSystemCodexRulesIntoManagedHome(systemHomePath, targetHome)
}

export function syncCodexGlobalInstructionsIntoManagedHome(homes: {
  systemHomePath: string
  managedHomePath: string
}): void {
  const { systemHomePath, managedHomePath } = homes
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
    previousSourceKey
  }: { preferCopy?: boolean; previousSourceKey?: string } = {}
): void {
  const sourcePath = join(systemHomePath, entryName)
  const targetPath = join(managedHomePath, entryName)
  const copyPaths = { sourcePath, targetPath, managedHomePath, entryName }
  const changingInstructions =
    entryName === CODEX_GLOBAL_INSTRUCTIONS_ENTRY &&
    previousSourceKey !== undefined &&
    previousSourceKey !== codexHomeStateKey(systemHomePath)
  // Distinguish unreadable sources from absent ones before deleting a managed copy.
  const sourceObservation = observeResolvedPathEntry(sourcePath)
  if (sourceObservation.kind === 'indeterminate') {
    assertInstructionMigration(changingInstructions, false)
    return
  }
  const link = observe(() => readlinkSync(targetPath))
  const current = link.kind === 'present' && linkTargetsMatch(link.value, sourcePath)
  if (
    current &&
    !preferCopy &&
    sourceObservation.kind === 'present' &&
    (entryName !== CODEX_GLOBAL_INSTRUCTIONS_ENTRY || sourceObservation.value.isFile())
  ) {
    return
  }
  const marker = readResourceMarker(managedHomePath, entryName)
  const ownsCopy = (): Exclude<CodexResourceCopyOwnership, null> => {
    const owned = targetIsOwnedFallbackCopy(copyPaths, marker, previousSourceKey)
    assertInstructionMigration(changingInstructions, owned !== null)
    return owned ?? false
  }
  if (link.kind === 'present') {
    assertInstructionMigration(changingInstructions, marker !== 'indeterminate')
    const owned = resourceMarkerOwnsLink(marker, link.value)
    const legacyOwned =
      !marker && legacyResourceLinkMatches(link.value, entryName, previousSourceKey)
    if (!current && !owned && !legacyOwned) {
      return
    }
    if (!removeSymlinkEntry(targetPath)) {
      throw new Error(`Cannot detach Codex resource ${entryName} from its previous home`)
    }
  }
  if (
    sourceObservation.kind === 'absent' ||
    (entryName === CODEX_GLOBAL_INSTRUCTIONS_ENTRY && !sourceObservation.value.isFile())
  ) {
    if (link.kind !== 'present') {
      if (!ownsCopy()) {
        return
      }
      rmSync(targetPath, { recursive: true, force: true })
    }
    clearCopiedResourceMarker(managedHomePath, entryName)
    return
  }
  // Unreadable targets must not enter the copier's removal path.
  const targetObservation = observe(() => lstatSync(targetPath))
  if (targetObservation.kind === 'indeterminate') {
    assertInstructionMigration(changingInstructions, false)
    return
  }
  if (targetObservation.kind === 'present') {
    const owned = ownsCopy()
    const isReplaceable =
      owned ||
      (entryName === CODEX_SKILLS_ENTRY &&
        targetObservation.value.isDirectory() &&
        holdsOnlyCodexSystemSkills(targetPath))
    if (!isReplaceable) {
      return
    }
    // Avoid rewriting unchanged instructions across UNC on every WSL launch.
    if (entryName === CODEX_GLOBAL_INSTRUCTIONS_ENTRY) {
      const contentsMatch = copiedFileContentsMatch(sourcePath, targetPath)
      assertInstructionMigration(changingInstructions, contentsMatch !== 'indeterminate')
      if (contentsMatch === 'match' && typeof owned === 'object') {
        markCopiedResource(managedHomePath, entryName, sourcePath, owned)
      }
      if (contentsMatch === 'match' || contentsMatch === 'indeterminate') {
        // Failed comparisons must preserve the potentially only readable copy.
        return
      }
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

  clearCopiedResourceMarker(managedHomePath, entryName)
  mkdirSync(dirname(targetPath), { recursive: true })
  if (preferCopy) {
    copySystemCodexResourceAsOwnedFallback(copyPaths, changingInstructions)
    return
  }

  // Record ownership first so a marker failure cannot strand an unmarked link.
  markCopiedResource(managedHomePath, entryName, sourcePath, { link: true })
  try {
    const sourceStat = lstatSync(sourcePath)
    symlinkSync(
      sourcePath,
      targetPath,
      sourceStat.isDirectory() && process.platform === 'win32' ? 'junction' : undefined
    )
  } catch (error) {
    // Windows may reject file symlinks. Only a successful fallback copy can own the target.
    clearCopiedResourceMarker(managedHomePath, entryName)
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
      copySystemCodexResourceAsOwnedFallback(copyPaths, changingInstructions)
    }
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
  paths: CodexResourceCopyPaths,
  changingInstructions: boolean
): void {
  const { sourcePath, targetPath, managedHomePath, entryName } = paths
  try {
    cpSync(sourcePath, targetPath, {
      recursive: true,
      force: false,
      errorOnExist: true,
      // Materialize symlinked instructions: WSL cannot use a copied host-side link.
      dereference: entryName === CODEX_GLOBAL_INSTRUCTIONS_ENTRY
    })
    const proof =
      entryName === CODEX_GLOBAL_INSTRUCTIONS_ENTRY
        ? { digest: digestFileContent(readFileSync(targetPath)) }
        : undefined
    markCopiedResource(managedHomePath, entryName, sourcePath, proof)
  } catch (copyError) {
    const code = copyError instanceof Error && 'code' in copyError ? copyError.code : undefined
    if (code === 'EEXIST' || code === 'ERR_FS_CP_EEXIST') {
      assertInstructionMigration(changingInstructions, false)
      return
    }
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
    console.warn('[codex-home] Resource sync failed:', entryName, copyError)
    assertInstructionMigration(changingInstructions, false)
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
