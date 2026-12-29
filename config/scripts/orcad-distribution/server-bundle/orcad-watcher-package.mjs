import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { x as extractTar } from 'tar'
import { parseAllDocuments } from 'yaml'
import { SERVER_TARGETS } from '../../../../src/shared/node-runtime/node-runtime-pin.ts'
import { currentTarget } from '../prebuilds/server-build-target.mjs'
import { runProcessSync } from '@orca/process-host'
import { preparePinnedNodeDir } from '../prebuilds/pinned-node-downloads.mjs'
import { stageNodeAddonApi } from '../prebuilds/orcad-prebuild-node-gyp.mjs'
import { verifyNativeBinaryFormat } from '../../native-build/native-binary-format.mjs'
import floors from '../../native-build/linux/verify-linux-glibc-floor.cjs'

const root = resolve(import.meta.dirname, '../../../..')
const require = createRequire(import.meta.url)
const archiveLimit = 16 * 1024 * 1024

export function parseWatcherLockfile(contents) {
  const packages = {}
  for (const document of parseAllDocuments(contents)) {
    if (document.errors.length) {
      throw document.errors[0]
    }
    Object.assign(packages, document.toJS()?.packages)
  }
  return { packages }
}

export function watcherPackageIdentity(target, version, lockfile) {
  if (!SERVER_TARGETS.includes(target)) {
    throw new Error(`Unsupported watcher target: ${target}`)
  }
  const name = `@parcel/watcher-${target}`
  const integrity = lockfile.packages?.[`${name}@${version}`]?.resolution?.integrity
  if (typeof integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]+=*$/.test(integrity)) {
    throw new Error(`The lockfile does not pin ${name}@${version}`)
  }
  return {
    integrity,
    url: `https://registry.npmjs.org/${name}/-/watcher-${target}-${version}.tgz`
  }
}

/** True when npm publishes a prebuilt `@parcel/watcher-<target>` the lockfile pins (every target except riscv64). */
export function hasLockfileWatcherPackage(target, version, lockfile) {
  return Boolean(
    typeof lockfile.packages?.[`@parcel/watcher-${target}@${version}`]?.resolution?.integrity ===
    'string'
  )
}

export function watcherVersion() {
  return require('@parcel/watcher/package.json').version
}

/** Where a locally built addon for a target without an npm prebuild is kept between builds. */
export function watcherSourceBuildPath(target, version = watcherVersion()) {
  return join(root, 'out', '.orcad-watchers', version, `${target}-src`, 'watcher.node')
}

function targetPlatformArch(target) {
  const [platform, arch, libc] = target.split('-')
  return { platform, arch, libc }
}

function verifyWatcherNativeBinary(path, target) {
  const { platform, arch, libc } = targetPlatformArch(target)
  if (platform !== 'linux') {
    verifyNativeBinaryFormat(path, platform, arch)
    return
  }
  // Addons are ET_DYN with no entry point, so the executable check does not apply; the ELF machine does.
  const machine = floors.readElfMachine(path)
  if (machine !== floors.ELF_MACHINE_BY_ARCH[arch]) {
    throw new Error(
      `${path} is e_machine ${machine}, expected ${floors.ELF_MACHINE_BY_ARCH[arch]} for ${platform}/${arch}/${libc}`
    )
  }
}

/**
 * npm publishes no `@parcel/watcher-linux-riscv64-glibc`, so that addon comes from a local build: a cross-built
 * file (build-orcad-prebuilds-cross.mjs), ORCA_WATCHER_NODE_PATH, or node-gyp on a matching host.
 */
export async function materializeSourceBuiltWatcher(target) {
  const version = watcherVersion()
  const { platform, arch, libc } = targetPlatformArch(target)
  const override = process.env.ORCA_WATCHER_NODE_PATH?.trim()
  if (override) {
    verifyWatcherNativeBinary(override, target)
    return override
  }
  const built = watcherSourceBuildPath(target, version)
  if (existsSync(built)) {
    verifyWatcherNativeBinary(built, target)
    return built
  }
  if (currentTarget() !== target) {
    throw new Error(
      `npm publishes no @parcel/watcher-${target}@${version} prebuild and this host (${currentTarget()}) cannot ` +
        `build one for ${platform}/${arch}${libc ? `/${libc}` : ''}. Build the slot with ` +
        'config/scripts/orcad-distribution/prebuilds/build-orcad-prebuilds-cross.mjs --target ' +
        `${target}, build it on a ${target} host, or point ORCA_WATCHER_NODE_PATH at a watcher.node for that target.`
    )
  }
  // node_modules may be a read-only package store, so node-gyp runs on a staged copy beside the cached addon.
  const sourceDir = dirname(require.resolve('@parcel/watcher/package.json'))
  const stagedDir = join(dirname(built), 'package')
  rmSync(stagedDir, { recursive: true, force: true })
  mkdirSync(stagedDir, { recursive: true })
  for (const entry of ['package.json', 'binding.gyp', 'src']) {
    cpSync(join(sourceDir, entry), join(stagedDir, entry), { recursive: true })
  }
  stageNodeAddonApi(sourceDir, stagedDir)
  const nodeDir = await preparePinnedNodeDir({
    target,
    workDir: join(root, 'out', '.orcad-watchers', version, `${target}-headers`)
  })
  console.log(`[orcad-watcher] building @parcel/watcher ${version} for ${target} from source`)
  const result = runProcessSync({
    program: process.execPath,
    args: [
      join(root, 'node_modules', 'node-gyp', 'bin', 'node-gyp.js'),
      'rebuild',
      `--arch=${arch}`,
      `--nodedir=${nodeDir}`
    ],
    cwd: stagedDir,
    stdio: 'inherit',
    timeoutMs: null
  })
  const builtInPackage = join(stagedDir, 'build', 'Release', 'watcher.node')
  if (result.code !== 0 || !existsSync(builtInPackage)) {
    throw new Error(`[orcad-watcher] node-gyp rebuild of @parcel/watcher for ${target} failed`)
  }
  verifyWatcherNativeBinary(builtInPackage, target)
  await mkdir(join(built, '..'), { recursive: true })
  copyFileSync(builtInPackage, built)
  rmSync(stagedDir, { recursive: true, force: true })
  return built
}

export function verifyWatcherArchive(bytes, integrity) {
  if (bytes.length > archiveLimit) {
    throw new Error('Watcher archive exceeds the size limit')
  }
  if (`sha512-${createHash('sha512').update(bytes).digest('base64')}` !== integrity) {
    throw new Error('Watcher archive does not match the lockfile integrity')
  }
}

// Fetch only these small release assets; ordinary installs remain host-only.
export async function materializeWatcherPackage(target) {
  const version = watcherVersion()
  const lockfile = parseWatcherLockfile(await readFile(join(root, 'pnpm-lock.yaml'), 'utf8'))
  if (!hasLockfileWatcherPackage(target, version, lockfile)) {
    return materializeSourceBuiltWatcher(target)
  }
  const { integrity, url } = watcherPackageIdentity(target, version, lockfile)
  const cache = join(root, 'out', '.orcad-watchers', version, target)
  const archivePath = join(cache, 'package.tgz')
  await mkdir(cache, { recursive: true })
  let bytes
  try {
    bytes = await readFile(archivePath)
    verifyWatcherArchive(bytes, integrity)
  } catch {
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new Error(`Watcher download failed: ${response.status} ${response.statusText}`)
    }
    const chunks = []
    let length = 0
    for await (const chunk of response.body) {
      length += chunk.length
      if (length > archiveLimit) {
        throw new Error('Watcher archive exceeds the size limit')
      }
      chunks.push(chunk)
    }
    bytes = Buffer.concat(chunks)
    verifyWatcherArchive(bytes, integrity)
    await writeFile(archivePath, bytes)
  }
  await extractTar({
    file: archivePath,
    cwd: cache,
    strict: true,
    filter: (path, entry) => path === 'package/watcher.node' && entry.type === 'File'
  })
  return join(cache, 'package', 'watcher.node')
}
