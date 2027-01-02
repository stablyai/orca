import { AiVaultScanIssueError } from '../../ai-vault/parsing/session-scan-issues'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  configuredVibeSessionSaveDir,
  observeVibeHomeConfig
} from '../../native-chat/transcript-history/mistral-vibe/vibe-session-paths'
import {
  isVibeSourceAccessDenied,
  isVibeSourceFileError
} from '../../native-chat/transcript-history/mistral-vibe/vibe-stored-session-error'
import { isUnreadableVibeStore } from '../../native-chat/transcript-history/mistral-vibe/vibe-stored-projection'
import { readUsageSourceCache, writeUsageSourceCache } from '../cache/usage-source-cache-file'
import type { VibeSessionReading } from './session-reader'
import { observeVibeUsageSource } from './session-usage-source'

import {
  readSessionLoggerUsage,
  sessionLoggerDirectory,
  sessionLoggerIdMatches
} from './session-logger-usage'
import { vibeMetadataFile } from '../../native-chat/transcript-history/mistral-vibe/vibe-metadata-file'
import { vibeModelPricing } from './model-pricing'
import { vibeSessionCatalog } from './session-catalog'
import { NativeReadingSelection } from './native-reading-selection'
import type { VibeSessionRollup } from './types'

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

function sessionReading(
  native?: VibeSessionReading | null,
  catalog?: { reading: VibeSessionReading | null }
) {
  const source = catalog?.reading
  if (
    native &&
    source &&
    source.event.timestamp === native.event.timestamp &&
    source.event.inputTokens === native.event.inputTokens &&
    source.event.outputTokens === native.event.outputTokens &&
    source.event.cachedInputTokens === native.event.cachedInputTokens
  ) {
    return {
      ...source,
      turns: native.turns,
      event: {
        ...source.event,
        model: source.event.model ?? native.event.model,
        cwd: source.event.cwd ?? native.event.cwd
      }
    }
  }
  return native ?? source ?? null
}

async function sessionDirectories(
  home: string,
  root: string,
  onDenied: () => void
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
        onDenied()
      }
      return []
    }
    throw error
  }
}

function hasKnownStore(
  previous: ReadonlyMap<string, VibeSessionRollup>,
  home: string,
  roots: Set<string>
) {
  for (const row of previous.values()) {
    if (
      row.readingSources?.some(
        (source) => source.home === home && source.path && roots.has(dirname(source.path))
      )
    ) {
      return true
    }
  }
  return false
}

export async function readVibeSessionReadings(
  homes: string[],
  onFilesScanned: ((count: number) => void) | undefined,
  userDataPath: string,
  cwds: readonly string[] = [],
  previousRollups: ReadonlyMap<string, VibeSessionRollup> = new Map()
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
  const selection = new NativeReadingSelection()
  const pricing = new Map<string, ReturnType<typeof vibeModelPricing>>()
  for (const home of [...new Set(homes)].sort()) {
    const { config, status } = await observeVibeHomeConfig(home)
    const prices = vibeModelPricing(config.models)
    pricing.set(home, prices)
    const saveDirs = new Set(
      [home, ...cwds].map((cwd) => configuredVibeSessionSaveDir(home, cwd, config))
    )
    const roots = new Set([...saveDirs].flatMap((dir) => [dir, join(dir, 'unified')]))
    const rejected = status === 'rejected'
    const homeKey = selection.register(home, prices, roots, rejected)
    // Revalidate default-store metadata only if this account was already using that store.
    if (rejected && !hasKnownStore(previousRollups, homeKey, roots)) {
      continue
    }
    for (const saveDir of saveDirs) {
      const root = join(saveDir, 'unified')
      for (const path of await sessionDirectories(home, saveDir, () =>
        selection.deny(homeKey, saveDir, 'root')
      )) {
        if (!sessionLoggerDirectory.test(basename(path))) {
          continue
        }
        const file = await vibeMetadataFile(path, 'meta.json', 4 * 1024 * 1024, () =>
          selection.deny(homeKey, path, 'session')
        )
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
        selection.observe(homeKey, path, row.reading)
        onFilesScanned?.(1)
      }
      const directories = await sessionDirectories(home, root, () =>
        selection.deny(homeKey, root, 'root')
      )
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
                  if (isVibeSourceAccessDenied(error)) {
                    selection.deny(homeKey, path, 'session')
                  }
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
          selection.observe(homeKey, path, sessionReading(native, catalog))
        } catch (error) {
          if (!isUnreadableVibeStore(error, path)) {
            throw error
          }
          if (isVibeSourceAccessDenied(error)) {
            selection.deny(homeKey, path, 'session')
          }
        }
        onFilesScanned?.(1)
      }
    }
  }
  if (selection.deniedHomes.size) {
    for (const row of previous.values()) {
      const recovered = selection.recoverCachedPath(
        row.path,
        sessionReading(row.reading, row.catalog),
        previousRollups
      )
      if (recovered && !next.has(row.path)) {
        next.set(row.path, row)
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
  return { ...selection.finish(previousRollups), pricing }
}
