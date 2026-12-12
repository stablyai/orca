import { AiVaultScanIssueError } from '../ai-vault/parsing/session-scan-issues'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  configuredVibeSessionSaveDir,
  readVibeHomeConfig
} from '../mistral-vibe/vibe-session-paths'
import {
  isVibeSourceAccessDenied,
  isVibeSourceFileError
} from '../mistral-vibe/vibe-stored-session-error'
import { isUnreadableVibeStore } from '../mistral-vibe/vibe-stored-projection'
import { readUsageSourceCache, writeUsageSourceCache } from '../usage/cache/usage-source-cache-file'
import type { VibeSessionReading } from './session-reader'
import { observeVibeUsageSource } from './session-usage-source'

import {
  readSessionLoggerUsage,
  sessionLoggerDirectory,
  sessionLoggerIdMatches
} from './session-logger-usage'
import { vibeMetadataFile } from '../mistral-vibe/vibe-metadata-file'
import { commonVibeRates, vibeModelPricing, type VibeRates } from './model-pricing'
import { vibeSessionCatalog } from './session-catalog'
import { vibeUsageHash } from './live-usage-index'

const rowSchema = lazyZodSchema(() => {
  const count = z.number().int().safe().nonnegative()
  const reading = z
    .object({
      startedAt: z.iso.datetime(),
      turns: count,
      event: z.object({
        rates: z
          .object({
            input: z.number().nonnegative().nullable(),
            cached: z.number().nonnegative().nullable(),
            output: z.number().nonnegative().nullable()
          })
          .nullable()
          .optional(),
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
  return z
    .object({
      path: z.string(),
      revision: z.string(),
      sessionLogger: z.literal(true).optional(),
      reading,
      catalog: z.object({ revision: z.string(), reading }).optional()
    })
    .refine(({ path, reading, catalog, sessionLogger }) =>
      [reading, catalog?.reading].every(
        (reading) =>
          !reading ||
          ((sessionLogger
            ? sessionLoggerIdMatches(path, reading.event.sessionId)
            : reading.event.sessionId === basename(path)) &&
            reading.event.eventKey === reading.event.sessionId &&
            reading.event.totalTokens === reading.event.inputTokens + reading.event.outputTokens &&
            reading.event.cachedInputTokens <= reading.event.inputTokens &&
            reading.event.reasoningOutputTokens === 0)
      )
    )
})

function addReading(
  readings: Map<string, VibeSessionReading>,
  source: VibeSessionReading | null,
  prices: ReadonlyMap<string, VibeRates | null>,
  owners: Map<string, string[]>,
  home: string
) {
  if (!source) {
    return
  }
  const current = source.event.model ? prices.get(source.event.model) : undefined
  const saved = source.event.rates
  const rates = saved
    ? {
        input: current?.input ?? saved.input,
        cached: current?.cached ?? saved.cached,
        output: current?.output ?? saved.output
      }
    : (current ?? null)
  const reading = { ...source, event: { ...source.event, rates } }

  const other = readings.get(reading.event.sessionId)
  if (
    !other ||
    reading.event.timestamp > other.event.timestamp ||
    (reading.event.timestamp === other.event.timestamp &&
      reading.event.totalTokens > other.event.totalTokens)
  ) {
    readings.set(reading.event.sessionId, reading)
    owners.set(reading.event.sessionId, [vibeUsageHash(home)])
  } else if (
    other.event.timestamp === reading.event.timestamp &&
    other.event.totalTokens === reading.event.totalTokens
  ) {
    other.event.rates =
      other.event.model === reading.event.model
        ? commonVibeRates(other.event.rates, reading.event.rates)
        : null
    owners.set(reading.event.sessionId, [
      ...new Set([...(owners.get(reading.event.sessionId) ?? []), vibeUsageHash(home)])
    ])
  }
}

async function sessionDirectories(
  home: string,
  root: string,
  deniedHomes: Set<string>
): Promise<string[]> {
  try {
    const inside = relative(resolve(home), resolve(root))
    if (
      !(await lstat(root)).isDirectory() ||
      (!isAbsolute(inside) &&
        inside !== '..' &&
        !inside.startsWith(`..${sep}`) &&
        relative(await realpath(home), await realpath(root)) !== inside)
    ) {
      return []
    }
    return (await readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(root, entry.name))
  } catch (error) {
    if (isVibeSourceFileError(error)) {
      if (isVibeSourceAccessDenied(error)) {
        deniedHomes.add(home)
      }
      return []
    }
    throw error
  }
}

export async function readVibeSessionReadings(
  homes: string[],
  onFilesScanned: ((count: number) => void) | undefined,
  userDataPath: string,
  cwds: readonly string[] = []
) {
  const ref = {
    path: join(userDataPath, 'orca-mistral-vibe-native-sources.json'),
    schemaVersion: 2,
    worktreeFingerprint: null
  }
  const cached = await readUsageSourceCache<unknown>(ref)
  type Row = z.infer<typeof rowSchema>
  const previous = new Map<string, Row>()
  for (const source of cached) {
    const row = rowSchema.safeParse(source)
    if (row.success) {
      previous.set(row.data.path, row.data)
    }
  }
  const next = new Map<string, Row>()
  const readings = new Map<string, VibeSessionReading>()
  const readingHomes = new Map<string, string[]>()
  const deniedHomes = new Set<string>()
  const pricing = new Map<string, ReturnType<typeof vibeModelPricing>>()
  for (const home of [...new Set(homes)].sort()) {
    const config = await readVibeHomeConfig(home)
    const prices = vibeModelPricing(config.models)
    pricing.set(home, prices)
    const saveDirs = new Set(
      [home, ...cwds].map((cwd) => configuredVibeSessionSaveDir(home, cwd, config))
    )
    for (const saveDir of saveDirs) {
      const root = join(saveDir, 'unified')
      for (const path of await sessionDirectories(home, saveDir, deniedHomes)) {
        if (!sessionLoggerDirectory.test(basename(path))) {
          continue
        }
        const file = await vibeMetadataFile(path, 'meta.json', 4 * 1024 * 1024)
        if (!file) {
          continue
        }
        const old = previous.get(path)
        let row = old?.sessionLogger && old.revision === file.revision ? old : undefined
        if (!row) {
          const bytes = await file.read()
          if (!bytes) {
            continue
          }
          row = {
            sessionLogger: true,
            path,
            revision: file.revision,
            reading: readSessionLoggerUsage(path, bytes)
          }
        }
        next.set(path, row)
        addReading(readings, row.reading, prices, readingHomes, home)
        onFilesScanned?.(1)
      }
      const directories = await sessionDirectories(home, root, deniedHomes)
      const index = directories.length ? await vibeSessionCatalog(root) : null
      for (const path of directories) {
        try {
          const old = previous.get(path)
          const sourceFile = await observeVibeUsageSource(path, old?.revision)
          const hit = old && old.revision === sourceFile.revision ? old : undefined
          const cachedIndex =
            index && hit?.catalog?.revision === index.revision ? hit.catalog : undefined
          const catalog = cachedIndex ?? (await index?.entry(path))
          let missedNativeRead = false
          let missingReader = false
          const native = hit
            ? hit.reading
            : await sourceFile.read().catch((error: unknown) => {
                missingReader = Boolean(catalog?.reading && error instanceof AiVaultScanIssueError)
                if (missingReader || isUnreadableVibeStore(error, path)) {
                  missedNativeRead = true
                  return null
                }
                throw error
              })
          if (hit && hit.catalog === catalog) {
            next.set(path, hit)
          } else if (
            sourceFile.revision &&
            !missingReader &&
            !missedNativeRead &&
            (await sourceFile.unchanged())
          ) {
            next.set(path, { path, revision: sourceFile.revision, reading: native, catalog })
          }
          const source = catalog?.reading ?? native
          if (
            source &&
            native &&
            catalog?.reading &&
            source.event.timestamp === native.event.timestamp &&
            source.event.inputTokens === native.event.inputTokens &&
            source.event.outputTokens === native.event.outputTokens &&
            source.event.cachedInputTokens === native.event.cachedInputTokens
          ) {
            addReading(
              readings,
              {
                ...source,
                turns: native.turns,
                event: {
                  ...source.event,
                  model: source.event.model ?? native.event.model,
                  cwd: source.event.cwd ?? native.event.cwd
                }
              },
              prices,
              readingHomes,
              home
            )
          } else {
            addReading(readings, native ?? source, prices, readingHomes, home)
          }
        } catch (error) {
          if (!isUnreadableVibeStore(error, path)) {
            throw error
          }
        }
        onFilesScanned?.(1)
      }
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
  return { readings, pricing, readingHomes, deniedHomes }
}
