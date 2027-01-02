import { execFile } from 'node:child_process'
import {
  access,
  cp,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink
} from 'node:fs/promises'
import { dirname, join } from 'node:path'

export type ServeSimRuntimeMaterializerOptions = {
  bundledPackageDir: string
  targetRootDir: string
  version: string
  arch?: string
  clearQuarantine?: (dir: string) => void | Promise<void>
}

const inFlightByTargetDir = new Map<string, Promise<string | null>>()

function pathExists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

function defaultClearQuarantine(dir: string): Promise<void> {
  if (process.platform !== 'darwin') {
    return Promise.resolve()
  }
  // Clear only quarantine: copied simulator dylibs have no Gatekeeper ticket, but other xattrs must survive.
  return new Promise<void>((resolve, reject) => {
    execFile('/usr/bin/xattr', ['-rd', 'com.apple.quarantine', dir], { timeout: 30_000 }, (err) => {
      if (err) {
        reject(err)
      } else {
        resolve()
      }
    })
  })
}

async function pruneStaleServeSimRuntimes(
  targetRootDir: string,
  keepVersion: string
): Promise<void> {
  let entries: string[]
  try {
    entries = await readdir(targetRootDir)
  } catch {
    return
  }
  for (const entryName of entries) {
    if (entryName === keepVersion) {
      continue
    }
    try {
      await rm(join(targetRootDir, entryName), { recursive: true, force: true })
    } catch {
      // Old-version cleanup is best-effort; a locked file must not block materialization.
    }
  }
}

async function readDependencyNames(packageDir: string): Promise<string[]> {
  const manifest: unknown = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'))
  if (!manifest || typeof manifest !== 'object' || !('dependencies' in manifest)) {
    return []
  }
  const { dependencies } = manifest
  return dependencies && typeof dependencies === 'object' ? Object.keys(dependencies) : []
}

// Link bare imports to bundled dependencies; moved bundles make existing links stale.
async function bundledDependencyLinks(
  bundledPackageDir: string,
  runtimeNodeModulesDir: string
): Promise<{ linkPath: string; targetPath: string }[]> {
  const bundledNodeModulesDir = dirname(await realpath(bundledPackageDir))
  const names = await readDependencyNames(bundledPackageDir)
  const links: { linkPath: string; targetPath: string }[] = []
  for (const name of names) {
    const targetPath = join(bundledNodeModulesDir, name)
    if (await pathExists(targetPath)) {
      links.push({ linkPath: join(runtimeNodeModulesDir, name), targetPath })
    }
  }
  return links
}

async function isMaterializedRuntimeCurrent(
  bundledPackageDir: string,
  versionDir: string
): Promise<boolean> {
  const nodeModulesDir = join(versionDir, 'node_modules')
  if (!(await pathExists(join(nodeModulesDir, 'serve-sim', 'dist', 'serve-sim.js')))) {
    return false
  }
  try {
    // Keyed by Orca's version, so a build bundling another serve-sim under the same version must recopy.
    const bundledManifest = await readFile(join(bundledPackageDir, 'package.json'), 'utf8')
    if (
      bundledManifest !==
      (await readFile(join(nodeModulesDir, 'serve-sim', 'package.json'), 'utf8'))
    ) {
      return false
    }
    const links = await bundledDependencyLinks(bundledPackageDir, nodeModulesDir)
    for (const { linkPath, targetPath } of links) {
      if ((await realpath(linkPath)) !== (await realpath(targetPath))) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

async function runMaterializeServeSimRuntime(
  options: ServeSimRuntimeMaterializerOptions,
  runtimeKey: string,
  targetDir: string,
  packageDir: string
): Promise<string | null> {
  const { bundledPackageDir, targetRootDir } = options
  const clearQuarantine = options.clearQuarantine ?? defaultClearQuarantine
  if (await isMaterializedRuntimeCurrent(bundledPackageDir, targetDir)) {
    return packageDir
  }
  const stagingDir = join(targetRootDir, `.staging-${runtimeKey}-${process.pid}`)
  const stagingNodeModulesDir = join(stagingDir, 'node_modules')
  try {
    await mkdir(targetRootDir, { recursive: true })
    await pruneStaleServeSimRuntimes(targetRootDir, runtimeKey)
    await rm(stagingDir, { recursive: true, force: true })
    await rm(targetDir, { recursive: true, force: true })
    const stagingPackageDir = join(stagingNodeModulesDir, 'serve-sim')
    // Why realpath: cp copies a symlinked package dir (pnpm layout) as a link back into the bundle.
    await cp(await realpath(bundledPackageDir), stagingPackageDir, { recursive: true })
    // Why before linking: the recursive xattr walk must not reach into the signed bundle.
    await clearQuarantine(stagingPackageDir)
    for (const { linkPath, targetPath } of await bundledDependencyLinks(
      bundledPackageDir,
      stagingNodeModulesDir
    )) {
      await mkdir(dirname(linkPath), { recursive: true })
      await symlink(targetPath, linkPath, 'junction')
    }
    try {
      await rename(stagingDir, targetDir)
    } catch (error) {
      // Another app instance sharing userData may have finished first.
      if (!(await isMaterializedRuntimeCurrent(bundledPackageDir, targetDir))) {
        throw error
      }
    }
    return (await isMaterializedRuntimeCurrent(bundledPackageDir, targetDir)) ? packageDir : null
  } catch {
    return null
  } finally {
    await rm(stagingDir, { recursive: true, force: true })
  }
}

// Relocate the whole package for relative helper/dylib paths while preserving the signed bundle.
export function materializeServeSimRuntime(
  options: ServeSimRuntimeMaterializerOptions
): Promise<string | null> {
  const arch = options.arch ?? process.arch
  const runtimeKey = `${options.version}-${arch}`
  const targetDir = join(options.targetRootDir, runtimeKey)
  const existing = inFlightByTargetDir.get(targetDir)
  if (existing) {
    return existing
  }
  const packageDir = join(targetDir, 'node_modules', 'serve-sim')
  const promise = runMaterializeServeSimRuntime(options, runtimeKey, targetDir, packageDir).finally(
    () => {
      if (inFlightByTargetDir.get(targetDir) === promise) {
        inFlightByTargetDir.delete(targetDir)
      }
    }
  )
  inFlightByTargetDir.set(targetDir, promise)
  return promise
}
