import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  readIdentity,
  readIndexedPackStems,
  type FileIdentity
} from './repo-pack-index-swap-recovery'

const FILE_BATCH = 256

export type StoreListing = {
  startedAt: Date
  identity: FileIdentity
  stems: string[]
  unindexed: number
  /** Unindexed packs left out because Git may be deleting them. */
  skippedOlder: number
}

/**
 * Packs to index now. An unindexed pack older than the live index was left out by Git, usually
 * because it is about to be deleted, so it waits for the ordinary job.
 */
export async function listPackStore(directory: string): Promise<StoreListing> {
  const startedAt = new Date()
  const live = join(directory, 'multi-pack-index')
  const identity = await readIdentity(live)
  const indexed = await readIndexedPackStems(live)
  const liveMtimeMs = identity ? (await stat(live)).mtimeMs : 0
  const names = new Set(await readdir(directory))
  // Git writes `.idx` last, so both files mean a complete pack; dot names are packs not yet installed.
  const complete = [...names]
    .filter((name) => name.endsWith('.idx') && !name.startsWith('.'))
    .map((name) => name.slice(0, -'.idx'.length))
    .filter((stem) => names.has(`${stem}.pack`))
  const stems = complete.filter((stem) => indexed?.has(stem))
  const unindexed = complete.filter((stem) => !indexed?.has(stem))
  let added = 0
  for (let at = 0; at < unindexed.length; at += FILE_BATCH) {
    const batch = unindexed.slice(at, at + FILE_BATCH)
    const times = await Promise.all(
      batch.map((stem) => stat(join(directory, `${stem}.idx`)).catch(() => undefined))
    )
    const newer = batch.filter((_, index) => (times[index]?.mtimeMs ?? 0) > liveMtimeMs)
    stems.push(...newer)
    added += newer.length
  }
  return { startedAt, identity, stems, unindexed: added, skippedOlder: unindexed.length - added }
}
