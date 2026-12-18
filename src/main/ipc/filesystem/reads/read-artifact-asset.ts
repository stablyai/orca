import { constants, type BigIntStats } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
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

function matches(before: BigIntStats, current: BigIntStats): boolean {
  return (
    current.isFile() &&
    current.nlink === 1n &&
    before.dev === current.dev &&
    before.ino === current.ino &&
    before.size === current.size &&
    before.ctimeNs === current.ctimeNs &&
    before.mtimeNs === current.mtimeNs
  )
}

async function inspect(root: string, parts: string[]) {
  let path = root
  for (const part of parts.slice(0, -1)) {
    path = join(path, part)
    if (!(await lstatBigInt(path)).isDirectory()) {
      return null
    }
  }
  path = join(root, ...parts)
  const stats = await lstatBigInt(path)
  if (!stats.isFile() || stats.nlink !== 1n) {
    return null
  }
  const canonical = await realpath(path)
  if (
    path !== canonical &&
    (path.toLowerCase() !== canonical.toLowerCase() ||
      stats.ino === 0n ||
      !matches(stats, await lstatBigInt(canonical)))
  ) {
    return null
  }
  return { path, stats }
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
  try {
    const folder = dirname(resolve(documentPath))
    const root = await realpath(folder)
    if (/^[\\/]{2}/.test(root) || !(await lstatBigInt(documentPath)).isFile()) {
      return null
    }
    const entry = await inspect(root, parts)
    if (!entry || entry.stats.size <= 0n || entry.stats.size > maxBytes) {
      return null
    }
    // Bind the whole snapshot to one file, even if another process replaces the path mid-read.
    const handle = await open(entry.path, LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0))
    try {
      if (!matches(entry.stats, await handle.stat({ bigint: true }))) {
        return null
      }
      const size = Number(entry.stats.size)
      const bytes = await readFileHandleBytes(handle, 0, size)
      const after = await inspect(root, parts)
      if (
        bytes.length !== size ||
        !after ||
        !matches(entry.stats, after.stats) ||
        !matches(entry.stats, await handle.stat({ bigint: true })) ||
        (await realpath(folder)) !== root
      ) {
        return null
      }
      return Uint8Array.from(bytes)
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}
