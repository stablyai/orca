import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  FileTooLargeError,
  LOCAL_READ_OPEN_FLAGS,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'
import {
  isVibeSourceFileError,
  isVibeSourceAccessDenied
} from '../../native-chat/transcript-history/mistral-vibe/vibe-stored-session-error'
import type { MistralVibeUsagePersistedFile } from './types'

const MAX_EVENT_BYTES = 64 * 1024
export const isVibeLedgerName = (name: string): boolean => /^[a-f0-9]{64}\.json$/.test(name)
export const vibeLiveUsageRoot = (home: string): string => join(home, 'orca-usage', 'v1')
export const vibeUsageHash = (key: string): string => createHash('sha256').update(key).digest('hex')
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
      previousEventHash: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      previousCounts: z
        .object({
          inputTokens: count(),
          outputTokens: count(),
          cachedInputTokens: count()
        })
        .optional(),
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
    if (row.success && `${vibeUsageHash(row.data.eventKey)}.json` === name) {
      return { ...row.data, timestamp: new Date(row.data.timestamp).toISOString() }
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error
    }
  }
  return null
}

async function readVibeUsageLedgerEntry(
  path: string,
  name: string,
  previous: MistralVibeUsagePersistedFile
): Promise<MistralVibeUsagePersistedFile | null | undefined> {
  const expected = await lstat(path, { bigint: true })
  if (
    !expected.isFile() ||
    expected.size > MAX_EVENT_BYTES ||
    (!constants.O_NOFOLLOW && expected.ino === 0n)
  ) {
    return null
  }
  const stamp = fingerprint(expected)
  if (previous.fingerprint === stamp) {
    return previous
  }
  const file = await open(path, LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0))
  try {
    const actual = await file.stat({ bigint: true })
    if (!actual.isFile() || fingerprint(actual) !== stamp) {
      return undefined
    }
    const bytes = await readLocalFileBounded(file, MAX_EVENT_BYTES, Number(actual.size))
    if (fingerprint(await file.stat({ bigint: true })) !== stamp) {
      return undefined
    }
    return { path, fingerprint: stamp, event: decodeEvent(bytes, name) }
  } finally {
    await file.close()
  }
}

export async function readLegacyObservation(
  root: string,
  name: string,
  previousFingerprint: string
): Promise<MistralVibeUsagePersistedFile | null> {
  if (!isVibeLedgerName(name)) {
    throw new Error('Invalid filename in the legacy Vibe usage index')
  }
  const path = join(root, name)
  const previous = { path, fingerprint: previousFingerprint, event: null }
  try {
    const row = await readVibeUsageLedgerEntry(path, name, previous)
    if (row === undefined) {
      return null
    }
    if (row) {
      return row
    }
  } catch (error) {
    if (
      error instanceof FileTooLargeError ||
      isVibeSourceAccessDenied(error) ||
      isDefinitiveAbsence(error)
    ) {
      return null
    }
    if (!isVibeSourceFileError(error)) {
      throw error
    }
  }
  // Keep the name in the audit rotation, including oversized, malformed and unreadable inputs.
  return { path, fingerprint: 'unread', event: null }
}
