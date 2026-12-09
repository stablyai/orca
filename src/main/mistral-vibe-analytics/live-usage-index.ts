import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  FileTooLargeError,
  LOCAL_READ_OPEN_FLAGS,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import { vibeLiveUsageRoot } from './live-usage'
import type { MistralVibeUsagePersistedFile } from './types'

const MAX_EVENT_BYTES = 64 * 1024
const count = () => z.number().int().safe().nonnegative()
const eventSchema = lazyZodSchema(() =>
  z
    .object({
      sessionId: z.string().min(1),
      turnId: z.string().min(1),
      eventKey: z.string().min(1),
      timestamp: z.iso.datetime(),
      cwd: z.string().nullable(),
      model: z.string().nullable(),
      inputTokens: count(),
      outputTokens: count(),
      cachedInputTokens: count(),
      reasoningOutputTokens: count(),
      totalTokens: count()
    })
    .refine(
      (event) =>
        event.totalTokens === event.inputTokens + event.outputTokens &&
        event.cachedInputTokens <= event.inputTokens &&
        event.reasoningOutputTokens <= event.outputTokens
    )
)

function fingerprint(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join(':')
}

function decodeEvent(bytes: Buffer, name: string): MistralVibeUsagePersistedFile['event'] {
  try {
    const row = eventSchema.safeParse(JSON.parse(bytes.toString('utf8')))
    if (
      row.success &&
      `${createHash('sha256').update(row.data.eventKey).digest('hex')}.json` === name
    ) {
      return { ...row.data, timestamp: new Date(row.data.timestamp).toISOString() }
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error
    }
  }
  return null
}

async function readEntry(
  path: string,
  name: string,
  previous: MistralVibeUsagePersistedFile | undefined
): Promise<MistralVibeUsagePersistedFile | null> {
  const expected = await lstat(path, { bigint: true })
  if (
    !expected.isFile() ||
    expected.size > MAX_EVENT_BYTES ||
    (!constants.O_NOFOLLOW && expected.ino === 0n)
  ) {
    return null
  }
  const stamp = fingerprint(expected)
  if (
    previous?.fingerprint === stamp &&
    (previous.event === null || eventSchema.safeParse(previous.event).success)
  ) {
    return previous
  }
  const file = await open(path, LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0))
  try {
    const actual = await file.stat({ bigint: true })
    if (!actual.isFile() || fingerprint(actual) !== stamp) {
      return null
    }
    const bytes = await readLocalFileBounded(file, MAX_EVENT_BYTES, Number(actual.size))
    if (fingerprint(await file.stat({ bigint: true })) !== stamp) {
      return null
    }
    return { path, fingerprint: stamp, event: decodeEvent(bytes, name) }
  } finally {
    await file.close()
  }
}

export async function readVibeUsageLedger(
  home: string,
  previous: ReadonlyMap<string, MistralVibeUsagePersistedFile>,
  onFilesScanned?: (count: number) => void
): Promise<MistralVibeUsagePersistedFile[]> {
  const root = vibeLiveUsageRoot(home)
  let names: string[]
  try {
    names = await readdir(root)
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ) {
      return []
    }
    throw error
  }
  const entries: MistralVibeUsagePersistedFile[] = []
  for (const name of names) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) {
      continue
    }
    const path = join(root, name)
    try {
      const entry = await readEntry(path, name, previous.get(path))
      if (entry) {
        entries.push(entry)
      }
    } catch (error) {
      if (
        !(error instanceof FileTooLargeError) &&
        !(
          error instanceof Error &&
          'code' in error &&
          ['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR', 'ELOOP', 'EISDIR', 'ENXIO'].includes(
            String(error.code)
          )
        )
      ) {
        throw error
      }
    }
    onFilesScanned?.(1)
  }
  return entries
}
