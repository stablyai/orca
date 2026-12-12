import { readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { vibeSessionRoot } from '../mistral-vibe/vibe-session-paths'
import { isVibeSourceFileError } from '../mistral-vibe/vibe-stored-session-error'
import { isUnreadableVibeStore } from '../mistral-vibe/vibe-stored-projection'
import { vibeStoreRevision } from '../mistral-vibe/vibe-store-revision'
import { readUsageSourceCache, writeUsageSourceCache } from '../usage/cache/usage-source-cache-file'
import { readVibeSession, type VibeSessionReading } from './session-reader'

const rowSchema = lazyZodSchema(() => {
  const count = z.number().int().safe().nonnegative()
  return z
    .object({
      path: z.string(),
      revision: z.string(),
      reading: z
        .object({
          startedAt: z.iso.datetime(),
          turns: count,
          event: z.object({
            sessionId: z.string(),
            eventKey: z.string(),
            timestamp: z.iso.datetime(),
            cwd: z.string().nullable(),
            model: z.string().nullable(),
            inputTokens: count,
            outputTokens: count,
            cachedInputTokens: count,
            reasoningOutputTokens: count,
            totalTokens: count
          })
        })
        .nullable()
    })
    .refine(
      ({ path, reading }) =>
        !reading ||
        (reading.event.sessionId === basename(path) &&
          reading.event.eventKey === reading.event.sessionId &&
          reading.event.totalTokens === reading.event.inputTokens + reading.event.outputTokens &&
          reading.event.cachedInputTokens <= reading.event.inputTokens &&
          reading.event.reasoningOutputTokens === 0)
    )
})

async function sessionDirectories(home: string): Promise<string[]> {
  try {
    const root = await vibeSessionRoot(home)
    return (await readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(root, entry.name))
  } catch (error) {
    if (isVibeSourceFileError(error)) {
      return []
    }
    throw error
  }
}

export async function readVibeSessionReadings(
  homes: string[],
  onFilesScanned: ((count: number) => void) | undefined,
  userDataPath: string
): Promise<Map<string, VibeSessionReading>> {
  const ref = {
    path: join(userDataPath, 'orca-mistral-vibe-native-sources.json'),
    schemaVersion: 1,
    worktreeFingerprint: null
  }
  const cached = await readUsageSourceCache<unknown>(ref)
  type Row = { path: string; revision: string; reading: VibeSessionReading | null }
  const previous = new Map<string, Row>()
  for (const source of cached) {
    const row = rowSchema.safeParse(source)
    if (row.success) {
      previous.set(row.data.path, row.data)
    }
  }
  const next = new Map<string, Row>()
  const readings = new Map<string, VibeSessionReading>()
  for (const home of new Set(homes)) {
    for (const path of await sessionDirectories(home)) {
      try {
        const revision = (await vibeStoreRevision(path))?.revision
        const old = previous.get(path)
        const hit = old && old.revision === revision ? old : undefined
        const reading = hit ? hit.reading : await readVibeSession(path)
        if (hit) {
          next.set(path, hit)
        } else if (revision && (await vibeStoreRevision(path))?.revision === revision) {
          next.set(path, { path, revision, reading })
        }
        if (reading) {
          const other = readings.get(reading.event.sessionId)
          if (
            !other ||
            reading.event.timestamp > other.event.timestamp ||
            (reading.event.timestamp === other.event.timestamp &&
              reading.event.totalTokens > other.event.totalTokens)
          ) {
            readings.set(reading.event.sessionId, reading)
          }
        }
      } catch (error) {
        if (!isUnreadableVibeStore(error, path)) {
          throw error
        }
      }
      onFilesScanned?.(1)
    }
  }
  if (
    next.size !== cached.length ||
    [...next.values()].some((row) => previous.get(row.path) !== row)
  ) {
    await writeUsageSourceCache(ref, [...next.values()]).catch((error: unknown) =>
      console.warn('[usage-scan] Could not persist native Vibe session cache', error)
    )
  }
  return readings
}
