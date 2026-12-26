import { open, readFile, readdir, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { isFileMissing } from '../../../../shared/errors/errno-code'
import { isProcessAlive } from '../../../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'

const SCRATCH_NAME = 'orca-pack-index-scratch'
// Far past the build timeout, so only a crashed attempt's folder is ever this old.
const SCRATCH_ABANDONED_MS = 60 * 60_000
const PNAM_CHUNK = 0x504e414d

export type FileIdentity = string | undefined

export async function readIdentity(file: string): Promise<FileIdentity> {
  try {
    const info = await stat(file, { bigint: true })
    return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}`
  } catch (error) {
    if (isFileMissing(error)) {
      return undefined
    }
    throw error
  }
}

/** Pack stems a multi-pack-index covers; undefined when there is none or it is not a SHA-1 index. */
export async function readIndexedPackStems(file: string): Promise<Set<string> | undefined> {
  const handle = await open(file, 'r').catch((error: unknown) => {
    if (isFileMissing(error)) {
      return undefined
    }
    throw error
  })
  if (!handle) {
    return undefined
  }
  try {
    const header = Buffer.alloc(12)
    await handle.read(header, 0, 12, 0)
    if (header.toString('latin1', 0, 4) !== 'MIDX' || header[5] !== 1) {
      return undefined
    }
    const table = Buffer.alloc((header[6] + 1) * 12)
    await handle.read(table, 0, table.length, 12)
    for (let at = 0; at + 24 <= table.length; at += 12) {
      if (table.readUInt32BE(at) === PNAM_CHUNK) {
        const start = Number(table.readBigUInt64BE(at + 4))
        const names = Buffer.alloc(Number(table.readBigUInt64BE(at + 16)) - start)
        await handle.read(names, 0, names.length, start)
        return new Set(
          names
            .toString('latin1')
            .split('\0')
            .filter(Boolean)
            .map((name) => name.replace(/\.(?:idx|pack)$/, ''))
        )
      }
    }
    return undefined
  } finally {
    await handle.close()
  }
}

export function packIndexScratchPath(commonDir: string): string {
  return join(commonDir, SCRATCH_NAME)
}

export async function recordScratchOwner(scratch: string): Promise<void> {
  await writeFile(join(scratch, 'owner'), JSON.stringify({ host: hostname(), pid: process.pid }))
}

async function isScratchAbandoned(scratch: string, ageMs: number): Promise<boolean> {
  if (ageMs > SCRATCH_ABANDONED_MS) {
    return true
  }
  try {
    const owner: unknown = JSON.parse(await readFile(join(scratch, 'owner'), 'utf8'))
    return (
      typeof owner === 'object' &&
      owner !== null &&
      'host' in owner &&
      'pid' in owner &&
      owner.host === hostname() &&
      typeof owner.pid === 'number' &&
      !isProcessAlive(owner.pid)
    )
  } catch {
    return false
  }
}

/** A crash mid-swap leaves Git's index lock behind, and every later Git index write then fails. */
export async function recoverAbandonedPackIndexSwap(commonDir: string): Promise<void> {
  const scratch = packIndexScratchPath(commonDir)
  const info = await stat(scratch).catch(() => undefined)
  if (!info || !(await isScratchAbandoned(scratch, Date.now() - info.mtimeMs))) {
    return
  }
  const lock = join(commonDir, 'objects', 'pack', 'multi-pack-index.lock')
  const [built, held] = await Promise.all([
    readIdentity(join(scratch, 'objects', 'pack', 'multi-pack-index')),
    readIdentity(lock)
  ])
  // The lock is a hard link to the built file, so a match proves it is ours and not Git's.
  if (built && built === held) {
    await unlink(lock)
  }
  await rm(scratch, { recursive: true, force: true })
}

/**
 * Remove an index that names a deleted pack: older Git cannot read through it, and Git cannot
 * rewrite it. Git removes such an index the same way, and lookups fall back to the packs' own.
 */
export async function dropBrokenPackIndex(directory: string): Promise<boolean> {
  const live = join(directory, 'multi-pack-index')
  const before = await readIdentity(live)
  const stems = before && (await readIndexedPackStems(live))
  if (!stems) {
    return false
  }
  const present = new Set(await readdir(directory))
  if ([...stems].every((stem) => present.has(`${stem}.pack`) && present.has(`${stem}.idx`))) {
    return false
  }
  if ((await readIdentity(live)) !== before) {
    return false
  }
  await rm(live, { force: true })
  return true
}
