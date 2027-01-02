import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveDaemonEntryClosureAsync } from './daemon-host-closure'
import {
  buildDaemonHostManifest,
  daemonHostProcessPackageDir,
  daemonHostRustPtyBinPath,
  daemonHostWindowsPowerDir,
  daemonHostWindowsRegistryDir,
  WINDOWS_POWER_REQUIRED,
  WINDOWS_REGISTRY_REQUIRED,
  destPath,
  toPosixRelative,
  type DaemonHostSources
} from './daemon-host-manifest'
import { mapWithConcurrencyUntilFailure } from '#shared/concurrency/map-with-concurrency'
import { DAEMON_HOST_FS_CONCURRENCY } from './daemon-host-tree-walk'
import { isPlainRecord } from '#shared/validation/plain-record'

export type CodeFileSource = { sourcePath: string; destRel: string }

export function isSafeRelativePath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !value.includes('\\') &&
    !value.includes(':') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  )
}

/** Export targets of the process-host package; null when its manifest is not a valid runtime. */
function processHostExportPaths(manifestText: string, packageDir: string): string[] | null {
  const manifest: unknown = JSON.parse(manifestText)
  if (
    !isPlainRecord(manifest) ||
    manifest.name !== '@orca/process-host' ||
    !isPlainRecord(manifest.exports)
  ) {
    return null
  }
  const paths: string[] = []
  for (const entry of Object.values(manifest.exports)) {
    if (!isPlainRecord(entry) || typeof entry.default !== 'string') {
      return null
    }
    const relative = entry.default.startsWith('./') ? entry.default.slice(2) : entry.default
    if (!isSafeRelativePath(relative) || !relative.startsWith('dist/')) {
      return null
    }
    paths.push(destPath(packageDir, relative))
  }
  return paths.length > 0 ? paths : null
}

type InventoryPlan = {
  /** Every path that must exist before the install can host a relocated daemon. */
  required: string[]
  processHostDir: string
  roots: CodeFileSource[]
  /** Roots included only when present. */
  optional: CodeFileSource[]
}

function inventoryPlan(
  sources: DaemonHostSources,
  daemonChunkPaths: readonly string[] = []
): InventoryPlan {
  const processHostDir = daemonHostProcessPackageDir(sources)
  const packageRel = toPosixRelative(sources.appDir, processHostDir)
  const registryDir = daemonHostWindowsRegistryDir(sources)
  const registryRel = toPosixRelative(sources.appDir, registryDir)
  const powerDir = daemonHostWindowsPowerDir(sources)
  const powerRel = toPosixRelative(sources.appDir, powerDir)
  const rustPtyBin = daemonHostRustPtyBinPath(sources)
  const outManifest = join(sources.resourcesPath, 'app.asar.unpacked', 'out', 'package.json')
  return {
    required: buildDaemonHostManifest(sources, daemonChunkPaths)
      .filter((op) => !op.optional)
      .map((op) => op.sourcePath),
    processHostDir,
    roots: [
      { sourcePath: sources.entrySourcePath, destRel: sources.entryRelPath },
      ...daemonChunkPaths.map((chunkPath) => ({
        sourcePath: chunkPath,
        destRel: toPosixRelative(sources.appDir, chunkPath)
      })),
      { sourcePath: join(processHostDir, 'package.json'), destRel: `${packageRel}/package.json` },
      { sourcePath: join(processHostDir, 'dist'), destRel: `${packageRel}/dist` },
      ...WINDOWS_REGISTRY_REQUIRED.map((relative) => ({
        sourcePath: destPath(registryDir, relative),
        destRel: `${registryRel}/${relative}`
      })),
      ...WINDOWS_POWER_REQUIRED.map((relative) => ({
        sourcePath: destPath(powerDir, relative),
        destRel: `${powerRel}/${relative}`
      })),
      { sourcePath: rustPtyBin, destRel: toPosixRelative(sources.appDir, rustPtyBin) }
    ],
    optional: [outManifest].map((sourcePath) => ({
      sourcePath,
      destRel: toPosixRelative(sources.appDir, sourcePath)
    }))
  }
}

function pathExists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

async function allExist(paths: readonly string[]): Promise<boolean> {
  return (
    await mapWithConcurrencyUntilFailure(paths, DAEMON_HOST_FS_CONCURRENCY, pathExists)
  ).every(Boolean)
}

/** Whether a process-host package dir (an install's or a staged copy's) has every export target. */
export async function processHostExportsPresentAsync(packageDir: string): Promise<boolean> {
  const exportPaths = processHostExportPaths(
    await readFile(join(packageDir, 'package.json'), 'utf8'),
    packageDir
  )
  return exportPaths !== null && (await allExist(exportPaths))
}

type DaemonHostInventoryRootsWithClosure = {
  roots: CodeFileSource[]
  daemonChunkPaths: string[]
}

/** Code roots and daemon chunk closure; null when the install cannot host a relocated daemon. */
export async function inventoryRootsWithClosureAsync(
  sources: DaemonHostSources
): Promise<DaemonHostInventoryRootsWithClosure | null> {
  let daemonChunkPaths: string[]
  try {
    daemonChunkPaths = await resolveDaemonEntryClosureAsync(sources.entrySourcePath)
  } catch {
    return null
  }
  const plan = inventoryPlan(sources, daemonChunkPaths)
  // Every fingerprint root (e.g. the registry addon) must exist, or a cold copy would publish an unusable build.
  if (!(await allExist([...plan.required, ...plan.roots.map((root) => root.sourcePath)]))) {
    return null
  }
  if (!(await processHostExportsPresentAsync(plan.processHostDir))) {
    return null
  }
  const present = await mapWithConcurrencyUntilFailure(
    plan.optional,
    DAEMON_HOST_FS_CONCURRENCY,
    (root) => pathExists(root.sourcePath)
  )
  return {
    roots: [...plan.roots, ...plan.optional.filter((_, index) => present[index])],
    daemonChunkPaths
  }
}

/** Code roots the fingerprint covers; null when the install cannot host a relocated daemon. */
export async function inventoryRootsAsync(
  sources: DaemonHostSources
): Promise<CodeFileSource[] | null> {
  const result = await inventoryRootsWithClosureAsync(sources)
  return result?.roots ?? null
}

/**
 * Matches copy destRels under any fingerprint root, optional ones included even when absent,
 * so a root an update creates mid-copy still counts as code.
 */
export function daemonHostCodeMatcher(
  sources: DaemonHostSources,
  daemonChunkPaths: readonly string[] = []
): (destRel: string) => boolean {
  const plan = inventoryPlan(sources, daemonChunkPaths)
  const rels = [...plan.roots, ...plan.optional].map((root) => root.destRel)
  return (destRel) => rels.some((rel) => destRel === rel || destRel.startsWith(`${rel}/`))
}
