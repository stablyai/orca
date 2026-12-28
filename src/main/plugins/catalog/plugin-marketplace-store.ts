import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { PLUGIN_COMMIT_PATTERN } from '#shared/plugins/installation/plugin-install-lockfile'
import { isValidatedPluginListing } from '#shared/plugins/catalog/plugin-catalog'
import {
  parsePluginMarketplaceAsync,
  parsePluginMarketplaceListingAsync,
  pluginMarketplaceGitSourceSchema,
  type AsyncCatalogParseResult,
  type PluginMarketplace,
  type PluginMarketplaceGitSource,
  type PluginMarketplaceV1
} from '#shared/plugins/catalog/plugin-marketplace'
import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'
import { errorMessage } from '#shared/errors/error-message'
import { writePluginFileAtomically } from '../installation/plugin-atomic-file-write'

export const PLUGIN_MARKETPLACE_SOURCE_LIMIT = 64
export const PLUGIN_MARKETPLACE_SOURCE_ID_PATTERN = /^[0-9a-f]{32}$/

const sourceIdSchema = lazyZodSchema(() => z.string().regex(PLUGIN_MARKETPLACE_SOURCE_ID_PATTERN))
const registeredSourceSchema = lazyZodSchema(() =>
  z.strictObject({
    id: sourceIdSchema,
    source: pluginMarketplaceGitSourceSchema,
    addedAt: z.number().finite().nonnegative()
  })
)
const sourceFileSchema = lazyZodSchema(() =>
  z.strictObject({
    schemaVersion: z.literal(1),
    sources: z.array(registeredSourceSchema).max(PLUGIN_MARKETPLACE_SOURCE_LIMIT)
  })
)
const snapshotFields = {
  sourceId: sourceIdSchema,
  source: pluginMarketplaceGitSourceSchema,
  marketplaceCommit: z.string().regex(PLUGIN_COMMIT_PATTERN),
  fetchedAt: z.number().finite().nonnegative()
}
// Why two cache keys: builds that predate release records parse `<id>.json` strictly, so a
// downgrade must find only v1-shaped data there and refetch rather than fail.
const legacySnapshotEnvelopeSchema = lazyZodSchema(() =>
  z.strictObject({
    schemaVersion: z.literal(1),
    ...snapshotFields,
    marketplace: z.unknown()
  })
)
const cachedSnapshotEnvelopeSchema = lazyZodSchema(() =>
  z.strictObject({
    schemaVersion: z.literal(2),
    ...snapshotFields,
    marketplace: z.unknown()
  })
)

export type PluginMarketplaceRegisteredSource = z.infer<typeof registeredSourceSchema>
export type PluginMarketplaceCachedSnapshot =
  | (Omit<z.infer<typeof cachedSnapshotEnvelopeSchema>, 'marketplace'> & {
      marketplace: PluginMarketplace
    })
  | (Omit<z.infer<typeof legacySnapshotEnvelopeSchema>, 'marketplace'> & {
      marketplace: PluginMarketplaceV1
    })

// Why a separate file: sources.json is parsed strictly by older builds, so it can't gain fields.
const seededDefaultsSchema = lazyZodSchema(() =>
  z.object({
    schemaVersion: z.literal(1),
    seeded: z.array(z.string().max(64)).max(16)
  })
)
export type PluginMarketplaceDefaultSource = 'community'

const SOURCE_FILE_MAX_BYTES = 2 * 1024 * 1024
const SNAPSHOT_FILE_MAX_BYTES = 16 * 1024 * 1024

export function marketplaceSourceId(source: PluginMarketplaceGitSource): string {
  const parsed = pluginMarketplaceGitSourceSchema.parse(source)
  return createHash('sha256')
    .update(`orca-plugin-marketplace-source-v1\0${parsed.url}\0${parsed.ref}`)
    .digest('hex')
    .slice(0, 32)
}

export class PluginMarketplaceStore {
  private readonly sourcesPath: string
  private readonly seededDefaultsPath: string
  private readonly snapshotDirectory: string
  private sources: PluginMarketplaceRegisteredSource[] | null = null
  private writeChain: Promise<void> = Promise.resolve()
  private readonly snapshots = new Map<string, Promise<PluginMarketplaceCachedSnapshot | null>>()

  constructor(pluginsDataDir: string) {
    const root = join(pluginsDataDir, 'marketplaces')
    this.sourcesPath = join(root, 'sources.json')
    this.seededDefaultsPath = join(root, 'seeded-defaults.json')
    this.snapshotDirectory = join(root, 'snapshots')
  }

  async listSources(): Promise<readonly PluginMarketplaceRegisteredSource[]> {
    await this.loadSources()
    return this.sources!
  }

  async addSource(
    source: PluginMarketplaceGitSource,
    addedAt = Date.now()
  ): Promise<PluginMarketplaceRegisteredSource> {
    const parsedSource = pluginMarketplaceGitSourceSchema.parse(source)
    const registration = registeredSourceSchema.parse({
      id: marketplaceSourceId(parsedSource),
      source: parsedSource,
      addedAt
    })
    await this.mutateSources((sources) => {
      if (sources.some((candidate) => candidate.id === registration.id)) {
        return [...sources]
      }
      if (sources.length >= PLUGIN_MARKETPLACE_SOURCE_LIMIT) {
        throw new Error(`marketplace source limit (${PLUGIN_MARKETPLACE_SOURCE_LIMIT}) reached`)
      }
      return [...sources, registration]
    })
    return this.sources!.find((candidate) => candidate.id === registration.id)!
  }

  async removeSource(sourceId: string): Promise<boolean> {
    const parsedId = sourceIdSchema.parse(sourceId)
    let removed = false
    await this.mutateSources((sources) => {
      const next = sources.filter((source) => source.id !== parsedId)
      removed = next.length !== sources.length
      return next
    })
    if (removed) {
      this.snapshots.delete(parsedId)
      await rm(this.snapshotPath(parsedId), { force: true })
      await rm(this.legacySnapshotPath(parsedId), { force: true })
    }
    return removed
  }

  /** Whether Orca already added this default source once; a user's later removal must stick. */
  async hasSeededDefault(name: PluginMarketplaceDefaultSource): Promise<boolean> {
    return (await this.readSeededDefaults()).includes(name)
  }

  async markDefaultSeeded(name: PluginMarketplaceDefaultSource): Promise<void> {
    const seeded = await this.readSeededDefaults()
    if (!seeded.includes(name)) {
      await writeAtomicJson(this.seededDefaultsPath, {
        schemaVersion: 1,
        seeded: [...seeded, name]
      })
    }
  }

  private async readSeededDefaults(): Promise<string[]> {
    try {
      return seededDefaultsSchema.parse(
        JSON.parse(await readBoundedText(this.seededDefaultsPath, SOURCE_FILE_MAX_BYTES))
      ).seeded
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return []
      }
      // Why seeded on corruption: re-adding a source the user removed is worse than not adding it.
      return ['community']
    }
  }

  async writeSnapshot(input: {
    source: PluginMarketplaceRegisteredSource
    marketplaceCommit: string
    fetchedAt?: number
    marketplace: PluginMarketplace
  }): Promise<PluginMarketplaceCachedSnapshot> {
    const rawMarketplace = input.marketplace
    const envelope = cachedSnapshotEnvelopeSchema.parse({
      schemaVersion: 2,
      sourceId: input.source.id,
      source: input.source.source,
      marketplaceCommit: input.marketplaceCommit,
      fetchedAt: input.fetchedAt ?? Date.now(),
      marketplace: rawMarketplace
    })
    let marketplace: PluginMarketplace
    if (isValidatedPluginListing(rawMarketplace)) {
      marketplace = rawMarketplace
    } else {
      const parsed = await parsePluginMarketplaceListingAsync(rawMarketplace)
      if (!parsed.success) {
        throw new z.ZodError(
          parsed.error.issues.map((issue) => ({
            ...issue,
            path: ['marketplace', ...issue.path]
          }))
        )
      }
      marketplace = parsed.data
    }
    const snapshot: PluginMarketplaceCachedSnapshot = { ...envelope, marketplace }
    await writeAtomicJson(this.snapshotPath(envelope.sourceId), snapshot, { compact: true })
    this.snapshots.set(envelope.sourceId, Promise.resolve(snapshot))
    return snapshot
  }

  /** Parsed once per process; every write goes through this store, which keeps it current. */
  async readSnapshot(sourceId: string): Promise<PluginMarketplaceCachedSnapshot | null> {
    const parsedId = sourceIdSchema.parse(sourceId)
    let snapshot = this.snapshots.get(parsedId)
    if (!snapshot) {
      const pending = this.readSnapshotFromDisk(parsedId)
      snapshot = pending
      this.snapshots.set(parsedId, pending)
      // Why: a failed read must be retried, not cached, without evicting a newer write.
      void pending.catch(() => {
        if (this.snapshots.get(parsedId) === pending) {
          this.snapshots.delete(parsedId)
        }
      })
    }
    return snapshot
  }

  private async readSnapshotFromDisk(
    sourceId: string
  ): Promise<PluginMarketplaceCachedSnapshot | null> {
    return (
      (await this.readSnapshotFile(
        this.snapshotPath(sourceId),
        sourceId,
        cachedSnapshotEnvelopeSchema,
        parsePluginMarketplaceListingAsync
      )) ??
      (await this.readSnapshotFile(
        this.legacySnapshotPath(sourceId),
        sourceId,
        legacySnapshotEnvelopeSchema,
        parsePluginMarketplaceAsync
      ))
    )
  }

  private async readSnapshotFile<
    TEnvelope extends { sourceId: string; marketplace?: unknown },
    TMarketplace extends PluginMarketplace
  >(
    path: string,
    sourceId: string,
    envelopeSchema: z.ZodType<TEnvelope>,
    parseMarketplace: (raw: unknown) => Promise<AsyncCatalogParseResult<TMarketplace>>
  ): Promise<(Omit<TEnvelope, 'marketplace'> & { marketplace: TMarketplace }) | null> {
    try {
      const envelope = envelopeSchema.parse(
        JSON.parse(await readBoundedText(path, SNAPSHOT_FILE_MAX_BYTES))
      )
      if (envelope.sourceId !== sourceId) {
        throw new Error('marketplace snapshot source identity does not match its cache path')
      }
      // Separate JSON.parse from the first validation slice so neither stacks on one event-loop turn.
      await yieldToEventLoop()
      const parsed = await parseMarketplace(envelope.marketplace)
      if (!parsed.success) {
        throw new z.ZodError(
          parsed.error.issues.map((issue) => ({
            ...issue,
            path: ['marketplace', ...issue.path]
          }))
        )
      }
      return { ...envelope, marketplace: parsed.data }
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return null
      }
      throw new Error(`marketplace snapshot is invalid: ${errorMessage(error)}`)
    }
  }

  private async loadSources(): Promise<void> {
    if (this.sources !== null) {
      return
    }
    try {
      const parsed = sourceFileSchema.parse(
        JSON.parse(await readBoundedText(this.sourcesPath, SOURCE_FILE_MAX_BYTES))
      )
      const ids = new Set<string>()
      for (const source of parsed.sources) {
        if (source.id !== marketplaceSourceId(source.source) || ids.has(source.id)) {
          throw new Error('marketplace source identity is inconsistent or duplicated')
        }
        ids.add(source.id)
      }
      this.sources = parsed.sources
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.sources = []
        return
      }
      throw new Error(`marketplace sources are invalid: ${errorMessage(error)}`)
    }
  }

  private async mutateSources(
    mutation: (
      sources: readonly PluginMarketplaceRegisteredSource[]
    ) => PluginMarketplaceRegisteredSource[]
  ): Promise<void> {
    const update = this.writeChain
      .catch(() => undefined)
      .then(async () => {
        await this.loadSources()
        const next = sourceFileSchema.parse({
          schemaVersion: 1,
          sources: mutation(this.sources!)
        }).sources
        await writeAtomicJson(this.sourcesPath, { schemaVersion: 1, sources: next })
        this.sources = next
      })
    this.writeChain = update
    await update
  }

  private snapshotPath(sourceId: string): string {
    return join(this.snapshotDirectory, `${sourceId}.v2.json`)
  }

  private legacySnapshotPath(sourceId: string): string {
    return join(this.snapshotDirectory, `${sourceId}.json`)
  }
}

async function readBoundedText(path: string, limit: number): Promise<string> {
  const chunks: Buffer[] = []
  let totalBytes = 0
  for await (const chunk of createReadStream(path)) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += bytes.byteLength
    if (totalBytes > limit) {
      throw new Error(`file exceeds its ${limit}-byte limit`)
    }
    chunks.push(bytes)
  }
  return Buffer.concat(chunks, totalBytes).toString('utf8')
}

async function writeAtomicJson(
  path: string,
  value: unknown,
  options?: { compact?: boolean }
): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  // Appending a newline makes V8 flatten a second multi-megabyte snapshot string on write.
  const text = options?.compact ? JSON.stringify(value) : `${JSON.stringify(value, null, 2)}\n`
  await writePluginFileAtomically(path, text)
}
