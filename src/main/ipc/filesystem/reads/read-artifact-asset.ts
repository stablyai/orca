import { constants, type BigIntStats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import {
  artifactAssetMime,
  type ArtifactAssetRead
} from '../../../../shared/artifacts/artifact-asset'
import { ARTIFACT_MAX_CONTENT_BYTES } from '../../../../shared/artifacts/artifacts'
import { lstatBigInt, open, realpath } from '../../../filesystem/asar-transparent-fs'
import {
  LOCAL_READ_OPEN_FLAGS,
  readFileHandleBytes
} from '../../../filesystem/local-file-io/local-regular-file-read'
import { isWindowsUnusableEntryName } from '../../../filesystem/windows-entry-name'
import { guardWslUncPathAccess } from '../../../wsl/filesystem/wsl-unc-access-gate'

// Darwin's O_NOFOLLOW_ANY rejects a symlink anywhere in the path and cannot be combined with O_NOFOLLOW.
const noFollow = process.platform === 'darwin' ? 0x20000000 : (constants.O_NOFOLLOW ?? 0)

// Linux O_PATH pins a directory without requiring permission to list it. Node omits this flag.
const directoryAccess = process.platform === 'linux' ? 0x200000 : LOCAL_READ_OPEN_FLAGS

function matches(before: BigIntStats, current: BigIntStats): boolean {
  return (
    before.mode === current.mode &&
    before.nlink === current.nlink &&
    before.dev === current.dev &&
    before.ino === current.ino &&
    before.size === current.size &&
    before.ctimeNs === current.ctimeNs &&
    before.mtimeNs === current.mtimeNs
  )
}

type Directory = { path: string; stats: BigIntStats; handle?: FileHandle }

async function openDirectory(path: string, lookup: string, dirs: Directory[]): Promise<boolean> {
  const stats = await lstatBigInt(lookup)
  if (!stats.isDirectory() || stats.ino === 0n) {
    return false
  }
  // Windows cannot open directories with fs.open. Verify each canonical parent and its change times.
  const handle =
    process.platform === 'win32'
      ? undefined
      : await open(lookup, directoryAccess | constants.O_DIRECTORY | noFollow)
  dirs.push({ path, stats, handle })
  return !handle || matches(stats, await handle.stat({ bigint: true }))
}

async function unchanged(dirs: Directory[]): Promise<boolean> {
  for (const { path, stats, handle } of dirs) {
    if (
      (handle && !matches(stats, await handle.stat({ bigint: true }))) ||
      !matches(stats, await lstatBigInt(path)) ||
      (await realpath(path)) !== path
    ) {
      return false
    }
  }
  return true
}

async function inspect(root: string, parts: string[], dirs: Directory[]) {
  if (!(await openDirectory(root, root, dirs))) {
    return null
  }
  for (const [i, name] of parts.entries()) {
    const parent = dirs[i]
    // Linux resolves a single component relative to the pinned parent, even after a rename.
    const lookup =
      process.platform === 'linux' && parent.handle
        ? join('/proc/self/fd', String(parent.handle.fd), name)
        : join(parent.path, name)
    const stats = await lstatBigInt(lookup)
    if (stats.isSymbolicLink() || stats.ino === 0n) {
      return null
    }
    const canonical = await realpath(lookup)
    if (
      dirname(canonical) !== parent.path ||
      basename(canonical).toLowerCase() !== name.toLowerCase() ||
      !matches(stats, await lstatBigInt(canonical))
    ) {
      return null
    }
    if (i === parts.length - 1) {
      return stats.isFile() && stats.nlink === 1n ? { lookup, canonical, stats } : null
    }
    if (!(await openDirectory(canonical, lookup, dirs)) || !matches(stats, dirs[i + 1].stats)) {
      return null
    }
  }
  return null
}

export async function readArtifactAsset({
  documentPath,
  relativePath,
  maxBytes
}: ArtifactAssetRead): Promise<Uint8Array | null> {
  if (
    typeof documentPath !== 'string' ||
    !isAbsolute(documentPath) ||
    /^[\\/]{2}/.test(documentPath) ||
    !/\.html?$/i.test(documentPath) ||
    typeof relativePath !== 'string' ||
    relativePath.length > 1024 ||
    !artifactAssetMime(relativePath) ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes <= 0 ||
    maxBytes > ARTIFACT_MAX_CONTENT_BYTES
  ) {
    return null
  }
  const parts = relativePath.split('/')
  if (parts.some(isWindowsUnusableEntryName)) {
    return null
  }
  // A mapped drive can start a stopped WSL distro even on the first realpath.
  const path = resolve(documentPath)
  try {
    return await guardWslUncPathAccess(path, () => readSnapshot(path, parts, maxBytes))
  } catch {
    return null
  }
}

async function readSnapshot(documentPath: string, parts: string[], maxBytes: number) {
  const dirs: Directory[] = []
  try {
    const folder = dirname(documentPath)
    const root = await realpath(folder)
    if (/^[\\/]{2}/.test(root) || !(await lstatBigInt(documentPath)).isFile()) {
      return null
    }
    const entry = await inspect(root, parts, dirs)
    if (!entry || entry.stats.size <= 0n || entry.stats.size > maxBytes) {
      return null
    }
    const handle = await open(entry.lookup, LOCAL_READ_OPEN_FLAGS | noFollow)
    try {
      if (!matches(entry.stats, await handle.stat({ bigint: true })) || !(await unchanged(dirs))) {
        return null
      }
      const size = Number(entry.stats.size)
      const bytes = await readFileHandleBytes(handle, 0, size)
      if (
        bytes.length !== size ||
        (await realpath(entry.lookup)) !== entry.canonical ||
        !matches(entry.stats, await lstatBigInt(entry.lookup)) ||
        !(await unchanged(dirs)) ||
        !matches(entry.stats, await handle.stat({ bigint: true })) ||
        (await realpath(folder)) !== root
      ) {
        return null
      }
      return Uint8Array.from(bytes)
    } finally {
      await handle.close()
    }
  } finally {
    await Promise.allSettled(dirs.flatMap(({ handle }) => (handle ? [handle.close()] : [])))
  }
}
