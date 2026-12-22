import { randomUUID } from 'node:crypto'
import {
  cpSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  publishFileWithoutOverwrite,
  writeFileAtomicallyIfUnchanged
} from '../../../filesystem/atomic-file-publication'
import { digestFileContent } from '../../../filesystem/file-content-observation'
import { codexHomeStateKey, codexRuntimeHomePath } from './codex-home-state'
import { getSystemCodexHomePath } from './codex-home-override'
import {
  assertResourceMigration,
  clearCopiedResourceMarker,
  legacyResourceLinkMatches,
  linkTargetsMatch,
  markCopiedResource,
  readResourceMarker,
  resourceMarkerOwnsLink,
  targetIsOwnedFallbackCopy,
  type CodexResourceCopyPaths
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
  const changingResource =
    previousSourceKey !== undefined && previousSourceKey !== codexHomeStateKey(systemHomePath)
  const migration = { previousSourceKey, changingResource }
  for (const entryName of CODEX_SYSTEM_RESOURCE_ENTRIES) {
    linkSystemCodexResource(systemHomePath, targetHome, entryName, migration)
  }
  syncSystemCodexRulesIntoManagedHome(systemHomePath, targetHome, changingResource)
}

export function syncCodexGlobalInstructionsIntoManagedHome(homes: {
  systemHomePath: string
  managedHomePath: string
}): void {
  const { systemHomePath, managedHomePath } = homes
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
    previousSourceKey,
    changingResource = false
  }: { preferCopy?: boolean; previousSourceKey?: string; changingResource?: boolean }
): void {
  const sourcePath = join(systemHomePath, entryName)
  const targetPath = join(managedHomePath, entryName)
  const copyPaths = { sourcePath, targetPath, managedHomePath, entryName }
  const instructions = entryName === CODEX_GLOBAL_INSTRUCTIONS_ENTRY
  // Distinguish unreadable sources from absent ones before deleting a managed copy.
  const sourceObservation = observeResolvedPathEntry(sourcePath)
  if (sourceObservation.kind === 'indeterminate') {
    assertResourceMigration(changingResource, false)
    return
  }
  const sourceFile = sourceObservation.kind === 'present' && sourceObservation.value.isFile()
  let contents: Buffer | undefined
  const readInstructions = () => (contents ??= readFileSync(sourcePath))
  if (changingResource && instructions && sourceFile) {
    readInstructions()
  }
  const link = observe(() => readlinkSync(targetPath))
  const current = link.kind === 'present' && linkTargetsMatch(link.value, sourcePath)
  if (
    current &&
    !preferCopy &&
    sourceObservation.kind === 'present' &&
    (!instructions || sourceFile)
  ) {
    return
  }
  const marker = readResourceMarker(managedHomePath, entryName)
  if (link.kind === 'present') {
    assertResourceMigration(changingResource, marker !== 'indeterminate')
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
  const removeOnly = sourceObservation.kind === 'absent' || (instructions && !sourceFile)
  // Unreadable targets must not enter the copier's removal path.
  const targetObservation = observe(() => lstatSync(targetPath, { bigint: true }))
  if (targetObservation.kind === 'indeterminate') {
    assertResourceMigration(changingResource, false)
    return
  }
  if (removeOnly && targetObservation.kind === 'absent' && link.kind !== 'present') {
    return
  }
  if (targetObservation.kind === 'present') {
    if (targetObservation.value.isSymbolicLink()) {
      assertResourceMigration(changingResource, false)
      return
    }
    const target = targetObservation.value
    const owned = targetIsOwnedFallbackCopy(copyPaths, marker, target, previousSourceKey)
    assertResourceMigration(changingResource, owned !== null)
    const isReplaceable =
      owned ||
      (!removeOnly &&
        entryName === CODEX_SKILLS_ENTRY &&
        owned !== null &&
        target.isDirectory() &&
        holdsOnlyCodexSystemSkills(targetPath))
    if (!isReplaceable) {
      return
    }
    // Avoid rewriting unchanged instructions across UNC on every WSL launch.
    if (!removeOnly && instructions && owned && typeof owned === 'object') {
      const source = observe(readInstructions)
      assertResourceMigration(changingResource, source.kind === 'present')
      if (source.kind !== 'present') {
        return
      }
      if (digestFileContent(source.value) === owned.digest) {
        if (
          marker &&
          marker !== 'indeterminate' &&
          (!marker.digest || marker.sourcePath !== sourcePath)
        ) {
          markCopiedResource(managedHomePath, entryName, sourcePath, owned)
        }
        return
      }
    }
    try {
      rmSync(targetPath, { recursive: true, force: true })
    } catch (error) {
      if (owned || changingResource) {
        throw error
      }
      // Best-effort: a locked or concurrently rewritten .system must not block the Codex launch.
      console.warn('[codex-home] Failed to replace Codex system skills folder:', targetPath, error)
      return
    }
  }

  clearCopiedResourceMarker(managedHomePath, entryName)
  if (removeOnly) {
    return
  }
  mkdirSync(dirname(targetPath), { recursive: true })
  if (!preferCopy) {
    markCopiedResource(managedHomePath, entryName, sourcePath, { link: true })
    try {
      const junction = process.platform === 'win32' && sourceObservation.value.isDirectory()
      symlinkSync(sourcePath, targetPath, junction ? 'junction' : undefined)
      return
    } catch (error) {
      clearCopiedResourceMarker(managedHomePath, entryName)
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
        assertResourceMigration(changingResource, false)
        return
      }
    }
  }
  copySystemCodexResourceAsOwnedFallback(copyPaths, changingResource, readInstructions)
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
  changingResource: boolean,
  readInstructions: () => Buffer
): void {
  const { sourcePath, targetPath, managedHomePath, entryName } = paths
  const stage =
    entryName === CODEX_GLOBAL_INSTRUCTIONS_ENTRY ? undefined : `${targetPath}.orca-${randomUUID()}`
  try {
    if (stage) {
      cpSync(sourcePath, stage, { recursive: true, force: false, errorOnExist: true })
    }
    const proof = stage ? { stage } : { digest: digestFileContent(readInstructions()) }
    const staged = markCopiedResource(managedHomePath, entryName, sourcePath, proof)
    if (stage) {
      if (staged?.isDirectory()) {
        // POSIX rename replaces empty directories. Claim the name exclusively first.
        if (process.platform !== 'win32') {
          mkdirSync(targetPath)
        }
        renameSync(stage, targetPath)
      } else if (!publishFileWithoutOverwrite(stage, targetPath)) {
        throw new Error('Codex resource target already exists')
      }
    } else {
      const contents = readInstructions()
      if (!writeFileAtomicallyIfUnchanged(targetPath, null, contents, { mode: 0o600 })) {
        throw new Error('Codex instruction target already exists')
      }
    }
  } catch (copyError) {
    clearCopiedResourceMarker(managedHomePath, entryName)
    console.warn('[codex-home] Resource sync failed:', entryName, copyError)
    assertResourceMigration(changingResource, false)
  } finally {
    if (stage) {
      rmSync(stage, { recursive: true, force: true })
    }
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
