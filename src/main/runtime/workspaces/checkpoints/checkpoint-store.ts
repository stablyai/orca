import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, readdir, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  CheckpointCard,
  type CheckpointHistory,
  type CheckpointRead,
  type CheckpointReceipt,
  type CheckpointSummary,
  type CheckpointWrite
} from '#shared/rpc-contract/workspaces/worktree-checkpoint'
import { syncDirectory, writeTempFileDurable } from '../../../filesystem/durable-file-write'
const stored = lazyZodSchema(() =>
  z.strictObject({
    series: z.string(),
    workspace: z.string(),
    host: z.string(),
    version: z.int().positive(),
    updatedAt: z.iso.datetime(),
    updatedBy: z.string(),
    restoredFrom: z.int().positive().nullable(),
    card: CheckpointCard
  })
)
type Entry = z.output<typeof stored>
export type CheckpointTarget = Pick<Entry, 'series' | 'workspace' | 'host'>
const root = (directory: string) => join(directory, 'workspace-checkpoints')
// Keep mutable names and opaque host identifiers out of filesystem paths.
const keyOf = (series: string) => createHash('sha256').update(series).digest('hex')
const file = (directory: string, key: string, version: number) =>
  join(root(directory), key, `${version}.json`)
async function names(path: string) {
  try {
    return await readdir(path)
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'ENOENT') {
      return []
    }
    throw error
  }
}
async function latest(directory: string, key: string) {
  const files = await names(join(root(directory), key))
  let version = 0
  let count = 0
  for (const name of files) {
    if (name.endsWith('.tmp')) {
      continue
    }
    if (!/^[1-9][0-9]*\.json$/.test(name)) {
      throw new Error('Unknown workspace checkpoint format')
    }
    version = Math.max(version, Number(name.slice(0, -5)))
    count++
  }
  if (count !== version) {
    throw new Error('Incomplete workspace checkpoint history')
  }
  return version
}
function head(series: string, version: number) {
  return { series, headVersion: version, headRevision: `v1:${series}:${version}` }
}
async function revision(directory: string, key: string, version: number): Promise<Entry> {
  const data = await readFile(file(directory, key, version), 'utf8')
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch {
    throw new Error('Unreadable workspace checkpoint')
  }
  const result = stored.safeParse(value)
  if (!result.success || result.data.version !== version || keyOf(result.data.series) !== key) {
    throw new Error('Invalid or unsupported workspace checkpoint')
  }
  return result.data
}
function summary({ card, ...metadata }: Entry): CheckpointSummary {
  return {
    ...metadata,
    supersedes: metadata.version - 1 || null,
    goal: card.goal,
    status: card.status
  }
}
export async function getCheckpoint(
  directory: string,
  series: string,
  version?: number
): Promise<CheckpointRead> {
  const key = keyOf(series)
  const current = await latest(directory, key)
  if (version && version > current) {
    throw new Error('Checkpoint version not found')
  }
  const entry = current ? await revision(directory, key, version ?? current) : null
  return {
    ...head(series, current),
    checkpoint: entry ? { ...summary(entry), ...entry.card } : null
  }
}
export async function checkpointHistory(
  directory: string,
  series: string | undefined,
  limit = 20,
  before?: number | string
): Promise<CheckpointHistory> {
  const entries: CheckpointSummary[] = []
  if (series) {
    const key = keyOf(series)
    const current = await latest(directory, key)
    let version = Math.min(current, typeof before === 'number' ? before - 1 : current)
    while (version > 0 && entries.length < limit) {
      entries.push(summary(await revision(directory, key, version--)))
    }
    return { entries, nextBefore: version > 0 ? version + 1 : null }
  }
  // Rolling a series forward never changes its position in the profile index.
  const keys = (await names(root(directory)))
    .filter((k) => /^[a-f0-9]{64}$/.test(k))
    .sort()
    .toReversed()
  let cursor: string | null = null
  for (const key of keys) {
    if (typeof before === 'string' && key >= before) {
      continue
    }
    const version = await latest(directory, key)
    if (!version) {
      continue
    }
    if (entries.length === limit) {
      return { entries, nextBefore: cursor }
    }
    entries.push(summary(await revision(directory, key, version)))
    cursor = key
  }
  return { entries, nextBefore: null }
}
function conflict() {
  return new Error(
    'Checkpoint revision conflict. Read the workspace checkpoint again before writing.'
  )
}
export async function appendCheckpoint(
  directory: string,
  target: CheckpointTarget,
  request: CheckpointWrite,
  verifyTarget: () => void
): Promise<CheckpointReceipt> {
  const key = keyOf(target.series)
  const current = await latest(directory, key)
  if (head(target.series, current).headRevision !== request.ifRevision) {
    throw conflict()
  }
  if (current) {
    await revision(directory, key, current)
  }
  const restoredFrom = 'fromVersion' in request ? request.fromVersion : null
  if (restoredFrom && restoredFrom > current) {
    throw new Error('Checkpoint version not found')
  }
  const card =
    'card' in request ? request.card : (await revision(directory, key, request.fromVersion)).card
  const version = current + 1
  const entry = stored.parse({
    ...target,
    version,
    updatedAt: new Date().toISOString(),
    updatedBy: 'CLI',
    restoredFrom,
    card
  })
  const folder = join(root(directory), key)
  const tmp = join(folder, `${randomUUID()}.tmp`)
  if (await mkdir(folder, { recursive: true, mode: 0o700 })) {
    await syncDirectory(directory)
    await syncDirectory(root(directory))
  }
  try {
    await writeTempFileDurable(tmp, JSON.stringify(entry), 0o600)
    // No await between the final catalog check and submitting the no-replace operation.
    // Writers with the same head compete for exactly the same version filename.
    verifyTarget()
    try {
      await link(tmp, file(directory, key, version))
    } catch (error) {
      if (errnoCodeOrUnknown(error) === 'EEXIST') {
        throw conflict()
      }
      throw error
    }
  } finally {
    await unlink(tmp).catch(() => {})
  }
  await syncDirectory(folder)
  return {
    ...head(target.series, version),
    checkpoint: summary(entry),
    retention: 'History stays in this runtime profile after workspace removal.'
  }
}
