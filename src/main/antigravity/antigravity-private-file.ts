import { constants, type BigIntStats } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import {
  LOCAL_READ_OPEN_FLAGS,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'

export async function privateEntry(path: string) {
  try {
    return await lstat(path, { bigint: true })
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error
    }
    return undefined
  }
}

function generation({ dev, ino, size, mtimeNs, ctimeNs }: BigIntStats) {
  return [dev, ino, size, mtimeNs, ctimeNs].join('-')
}

export async function readPrivateBytes(path: string, entry: BigIntStats, limit: number) {
  if (!entry.isFile() || entry.nlink !== 1n || entry.size > limit) {
    throw new Error('Unsafe private file.')
  }
  const handle = await open(path, LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0))
  try {
    const key = generation(entry)
    if (generation(await handle.stat({ bigint: true })) !== key) {
      throw new Error('Private file changed before reading.')
    }
    const bytes = await readLocalFileBounded(handle, limit, Number(entry.size))
    if (
      bytes.length !== Number(entry.size) ||
      generation(await lstat(path, { bigint: true })) !== key
    ) {
      throw new Error('Private file changed while reading.')
    }
    return bytes
  } finally {
    await handle.close()
  }
}

export function generationCache<T>() {
  const cache = new Map<string, { key: string; value: Promise<T> }>()
  return (path: string, entry: BigIntStats, load: () => Promise<T>) => {
    const key = generation(entry)
    const current = cache.get(path)
    if (current?.key === key) {
      return current.value
    }
    const value = load().catch((error: unknown) => {
      if (cache.get(path)?.value === value) {
        cache.delete(path)
      }
      throw error
    })
    cache.set(path, { key, value })
    return value
  }
}
