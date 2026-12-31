import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readdir, stat } from 'node:fs/promises'
import { join, win32 as winPath } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { renameWithWindowsRetry } from '../../../filesystem/windows-rename-retry'
import { currentBuildFingerprint, observedEntrySourcePath } from './daemon-host-observed-builds'
import { removeDaemonHostTree } from './daemon-host-tree-walk'
import {
  buildDaemonHostManifest,
  daemonHostFitsPathBudget,
  daemonHostProcessPackageDir,
  daemonHostRustPtyBinPath,
  destPath,
  executeManifest,
  toPosixRelative,
  WINDOWS_PROCESS_TREE_REQUIRED,
  type DaemonHostSources
} from './daemon-host-manifest'
import {
  collectDaemonHostBuildInventoryAsync,
  daemonHostBuildInventoryMatchesAsync,
  daemonHostBuildRuntimeMatches,
  inventoryFromFiles,
  readDaemonHostBuildMarker,
  writeDaemonHostBuildMarker,
  type DaemonHostBuildInventory,
  type DaemonHostBuildMarker
} from './daemon-host-build-inventory'
import { resolveDaemonEntryClosureAsync } from './daemon-host-closure'
import {
  daemonHostCodeMatcher,
  inventoryRootsWithClosureAsync,
  processHostExportsPresentAsync
} from './daemon-host-inventory-roots'
import { daemonHostStagingName } from './daemon-host-reclaim'

// Copy the Electron runtime outside NSIS's install-directory kill zone; failures fall back to the install runtime.

export type RelocatedDaemonHost = {
  execPath: string
  entryPath: string
}

const HOST_SUBDIR = 'daemon-host'
// Keep runtimes out of roaming storage; match the NSIS uninstall root in config/nsis/orca-installer-hooks.nsh.
const LOCAL_HOST_ROOT_NAME = 'Orca'

async function pathExists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false
  )
}

// Match getDaemonEntryPath() so relocation copies the same entry the install runtime would fork.
async function resolveEntrySourcePath(
  resourcesPath: string,
  observedEntryPath?: string
): Promise<string> {
  const unpackedRoot = join(resourcesPath, 'app.asar.unpacked')
  const direct = join(unpackedRoot, 'daemon-entry.js')
  if (await pathExists(direct)) {
    return direct
  }
  const nested = join(unpackedRoot, 'out', 'main', 'daemon-entry.js')
  return (await pathExists(nested)) ? nested : (observedEntryPath ?? nested)
}

/** orcad is packaged plain Node; require an Electron asar root before attempting relocation. */
export function isPackagedElectronWin32(): boolean {
  const environment = getAppEnvironment()
  return (
    process.platform === 'win32' &&
    environment.isPackaged() &&
    environment.getAppPath().includes('app.asar')
  )
}

async function collectDaemonHostSources(): Promise<DaemonHostSources | null> {
  if (!isPackagedElectronWin32()) {
    return null
  }
  const resourcesPath = process.resourcesPath
  if (typeof resourcesPath !== 'string' || resourcesPath.length === 0) {
    return null
  }
  const execPath = process.execPath
  const appDir = winPath.dirname(execPath)
  const entrySourcePath = await resolveEntrySourcePath(
    resourcesPath,
    observedEntrySourcePath({ execPath, resourcesPath })
  )
  return {
    appDir,
    execPath,
    resourcesPath,
    entrySourcePath,
    entryRelPath: toPosixRelative(appDir, entrySourcePath),
    windowsProcessTreeDir: join(resourcesPath, 'node_modules', '@vscode', 'windows-process-tree')
  }
}

function processTreeRelDir(sources: DaemonHostSources): string {
  return toPosixRelative(sources.appDir, sources.windowsProcessTreeDir)
}

async function processTreeFilesPresent(packageDir: string): Promise<boolean> {
  const present = await Promise.all(
    WINDOWS_PROCESS_TREE_REQUIRED.map((relative) =>
      pathExists(join(packageDir, ...relative.split('/')))
    )
  )
  return present.every(Boolean)
}

// Keep profile roots separate from legacy pruners; this profile cannot prove another profile's daemon dead.
const PROFILE_HOST_SUBDIR = 'daemon-host-profiles'

// Profiles share LOCALAPPDATA but have independent PID evidence, so each owns a separate mirror root.
function userDataProfileKey(userDataPath: string): string {
  const normalized = winPath.resolve(userDataPath).toLowerCase()
  return createHash('sha256').update(normalized).digest('hex').slice(0, 16)
}

/** This profile's mirror root; the only tree its prune may reclaim. */
export function getDaemonHostRootDir(): string {
  const userDataPath = getAppEnvironment().getPath('userData')
  const localAppData = process.env.LOCALAPPDATA
  if (typeof localAppData === 'string' && localAppData.length > 0) {
    return join(
      localAppData,
      LOCAL_HOST_ROOT_NAME,
      PROFILE_HOST_SUBDIR,
      userDataProfileKey(userDataPath)
    )
  }
  return join(userDataPath, HOST_SUBDIR)
}

let inFlightLookup: Promise<RelocatedDaemonHost | null> | null = null

/** Find a published host without copying; concurrent callers share one verification pass. */
export function getRelocatedDaemonHost(): Promise<RelocatedDaemonHost | null> {
  inFlightLookup ??= findPublishedHost().finally(() => {
    inFlightLookup = null
  })
  return inFlightLookup
}

// App version alone cannot identify same-version builds; require matching runtime and code inventory.
async function findPublishedHost(): Promise<RelocatedDaemonHost | null> {
  const sources = await collectDaemonHostSources()
  if (!sources || !(await hasBuildCandidates())) {
    return null
  }
  const inventory = await collectDaemonHostBuildInventoryAsync(sources)
  return findRelocatedDaemonHostAsync(
    sources,
    currentBuildFingerprint(sources, inventory?.fingerprint ?? null)
  )
}

type RelocatedBuildCandidate = RelocatedDaemonHost & {
  dest: string
  marker: DaemonHostBuildMarker
}

// Newest-first builds whose marker matches this runtime; callers still verify copied bytes.
async function relocatedBuildCandidates(
  sources: DaemonHostSources,
  fingerprint: string | null
): Promise<RelocatedBuildCandidate[]> {
  if (fingerprint === null) {
    return []
  }
  const version = getAppEnvironment().getVersion()
  const versionRoot = join(getDaemonHostRootDir(), version)
  const builds = await readdir(versionRoot, { withFileTypes: true }).catch(() => [])
  const markers = await Promise.all(
    builds
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('build-'))
      .map(async (entry) => ({
        dest: join(versionRoot, entry.name),
        marker: await readDaemonHostBuildMarker(join(versionRoot, entry.name))
      }))
  )
  return markers
    .sort((left, right) =>
      (right.marker?.completedAt ?? '').localeCompare(left.marker?.completedAt ?? '')
    )
    .flatMap(({ dest, marker }) =>
      marker &&
      daemonHostFitsPathBudget(sources, dest) &&
      marker.version === version &&
      daemonHostBuildRuntimeMatches(marker, sources) &&
      marker.fingerprint === fingerprint
        ? [
            {
              dest,
              marker,
              execPath: join(dest, marker.executableName),
              entryPath: destPath(dest, marker.entryRelPath)
            }
          ]
        : []
    )
}

async function candidateFilesPresent(
  sources: DaemonHostSources,
  candidate: RelocatedBuildCandidate
): Promise<boolean> {
  const rustPtyBin = destPath(
    candidate.dest,
    toPosixRelative(sources.appDir, daemonHostRustPtyBinPath(sources))
  )
  const present = await Promise.all([
    pathExists(candidate.execPath),
    pathExists(candidate.entryPath),
    pathExists(rustPtyBin),
    processTreeFilesPresent(destPath(candidate.dest, processTreeRelDir(sources)))
  ])
  return present.every(Boolean)
}

async function findRelocatedDaemonHostAsync(
  sources: DaemonHostSources,
  fingerprint: string | null
): Promise<RelocatedDaemonHost | null> {
  for (const candidate of await relocatedBuildCandidates(sources, fingerprint)) {
    if (
      (await daemonHostBuildInventoryMatchesAsync(candidate.dest, candidate.marker)) &&
      (await candidateFilesPresent(sources, candidate))
    ) {
      return { execPath: candidate.execPath, entryPath: candidate.entryPath }
    }
  }
  return null
}

let inFlightMaterialization: Promise<RelocatedDaemonHost | null> | null = null

/** Publish a complete immutable copy by rename off the event loop; null lets callers fall back. */
export function materializeRelocatedDaemonHost(): Promise<RelocatedDaemonHost | null> {
  // Concurrent launches share one copy instead of racing two staging trees.
  inFlightMaterialization ??= materializeOnce().finally(() => {
    inFlightMaterialization = null
  })
  return inFlightMaterialization
}

// Any published build means the source fingerprint is needed to pick or reject it.
async function hasBuildCandidates(): Promise<boolean> {
  const versionRoot = join(getDaemonHostRootDir(), getAppEnvironment().getVersion())
  const names = await readdir(versionRoot).catch(() => [])
  return names.some((name) => name.startsWith('build-'))
}

async function materializeOnce(): Promise<RelocatedDaemonHost | null> {
  // Join (or start) the shared lookup so a hook refresh and this launch hash each tree once.
  const existing = await getRelocatedDaemonHost()
  const sources = await collectDaemonHostSources()
  if (existing || !sources) {
    return existing
  }
  // A torn or unreadable source manifest falls back like a missing inventory did.
  const resolved = await inventoryRootsWithClosureAsync(sources).catch(() => null)
  if (!resolved) {
    return null
  }
  // With no build to compare against, skip hashing sources up front; the copy fingerprints its own bytes.
  if (!(await hasBuildCandidates())) {
    return publishRelocatedHost(sources, null, resolved.daemonChunkPaths)
  }
  // The lookup already hashed these sources, so this pass is stat-only cache hits.
  const inventory = await collectDaemonHostBuildInventoryAsync(sources, resolved.roots)
  return inventory ? publishRelocatedHost(sources, inventory, resolved.daemonChunkPaths) : null
}

async function publishRelocatedHost(
  sources: DaemonHostSources,
  inventory: DaemonHostBuildInventory | null,
  daemonChunkPaths: readonly string[]
): Promise<RelocatedDaemonHost | null> {
  // Reject incomplete sources before copying a runtime the mirror check would refuse anyway.
  if (!(await processTreeFilesPresent(sources.windowsProcessTreeDir))) {
    return null
  }
  const version = getAppEnvironment().getVersion()
  const versionRoot = join(getDaemonHostRootDir(), version)
  const nonce = randomBytes(6).toString('hex')
  // Keep the unique name short for conpty; the marker carries the fingerprint.
  const dest = join(versionRoot, `build-${nonce}`)
  if (!daemonHostFitsPathBudget(sources, dest)) {
    console.warn(`[daemon] Not relocating the daemon host: ${dest} is too deep for conpty.dll`)
    return null
  }
  const staging = join(versionRoot, daemonHostStagingName(process.pid, nonce))
  let published: DaemonHostBuildInventory
  try {
    await mkdir(versionRoot, { recursive: true })
    const hashes = await executeManifest(
      buildDaemonHostManifest(sources, daemonChunkPaths),
      staging,
      {
        isCode: daemonHostCodeMatcher(sources, daemonChunkPaths),
        ...(inventory
          ? { expected: new Map(inventory.files.map((file) => [file.path, file.sha256])) }
          : {})
      }
    )
    // Confirm the staged daemon entry's relative closure was copied and hashed completely
    // (guards against an update swapping daemon-entry.js between closure walk and copy).
    // Leave staging uncached so deleted staging trees never retain cache entries.
    const stagedEntry = destPath(staging, sources.entryRelPath)
    const stagedClosure = await resolveDaemonEntryClosureAsync(stagedEntry, { cache: false })
    for (const stagedChunk of stagedClosure) {
      if (!hashes.has(toPosixRelative(staging, stagedChunk))) {
        throw new Error('daemon-host relocation: staged daemon closure is outside the fingerprint')
      }
    }
    published =
      inventory ??
      inventoryFromFiles(
        sources,
        [...hashes].map(([path, sha256]) => ({ path, sha256 }))
      )
    // A cold copy has no expected inventory, so confirm the exports root validation relied on were copied.
    const stagedProcessHost = destPath(
      staging,
      toPosixRelative(sources.appDir, daemonHostProcessPackageDir(sources))
    )
    if (!(await processHostExportsPresentAsync(stagedProcessHost))) {
      throw new Error('daemon-host relocation: copy lacks a process-host export')
    }
    await writeDaemonHostBuildMarker(staging, version, published)
    // Publish a new immutable build (a live daemon may use an older one); retry Defender's brief holds.
    await renameWithWindowsRetry(staging, dest)
  } catch {
    await removeDaemonHostTree(staging).catch(() => {
      // Best-effort staging cleanup; a later launch reclaims it once this pid exits.
    })
    return null
  }
  currentBuildFingerprint(sources, published.fingerprint)
  return findRelocatedDaemonHostAsync(sources, published.fingerprint)
}
