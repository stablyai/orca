import { createHash } from 'node:crypto'
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  pluginMarketplaceGitSourceSchema,
  type PluginMarketplace,
  type PluginMarketplaceGitSource
} from '../../../shared/plugins/catalog/plugin-marketplace'
import {
  cachedSnapshotSchema,
  legacySnapshotSchema,
  releaseSnapshotSchema,
  readBoundedText,
  sourceIdSchema,
  writeAtomicJson,
  type PluginMarketplaceCachedSnapshot
} from './plugin-marketplace-store-files'
export {
  PLUGIN_MARKETPLACE_SOURCE_ID_PATTERN,
  type PluginMarketplaceCachedSnapshot
} from './plugin-marketplace-store-files'

export const PLUGIN_MARKETPLACE_SOURCE_LIMIT = 64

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
export type PluginMarketplaceRegisteredSource = z.infer<typeof registeredSourceSchema>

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

  /** A registration as last loaded; call listSources first. Synchronous so callers can recheck it
   *  immediately before a destructive step. */
  registeredSource(sourceId: string): PluginMarketplaceRegisteredSource | undefined {
    return this.sources?.find(({ id }) => id === sourceId)
  }

  /** Every catalog with a snapshot on disk, registered or not (team catalogs are not). */
  async snapshotSourceIds(): Promise<string[]> {
    const files = await readdir(this.snapshotDirectory).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        throw error
      }
      return []
    })
    const ids = new Set<string>()
    for (const file of files) {
      const id = /^([0-9a-f]{32})(?:\.v[23])?\.json$/.exec(file)?.[1]
      if (id) {
        ids.add(id)
      }
    }
    return [...ids]
  }

  async clearSnapshot(sourceId: string): Promise<void> {
    const id = sourceIdSchema.parse(sourceId)
    this.snapshots.delete(id)
    try {
      for (const path of this.snapshotPaths(id)) {
        await rm(path, { force: true })
      }
    } finally {
      // Why again: a read that started during removal must not cache what was just deleted.
      this.snapshots.delete(id)
    }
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
      await this.clearSnapshot(parsedId)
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
    const snapshot = cachedSnapshotSchema.parse({
      schemaVersion: 3,
      sourceId: input.source.id,
      source: input.source.source,
      marketplaceCommit: input.marketplaceCommit,
      fetchedAt: input.fetchedAt ?? Date.now(),
      marketplace: input.marketplace
    })
    await writeAtomicJson(this.snapshotPath(input.source.id), snapshot)
    this.snapshots.set(input.source.id, Promise.resolve(snapshot))
    // Why remove it: the v3 file supersedes it, and a downgraded build without it refetches.
    await rm(this.releaseSnapshotPath(input.source.id), { force: true }).catch(() => undefined)
    return snapshot
  }

  /** Parsed once per process; every write goes through this store, which keeps it current. */
  async readSnapshot(sourceId: string): Promise<PluginMarketplaceCachedSnapshot | null> {
    const parsedId = sourceIdSchema.parse(sourceId)
    let snapshot = this.snapshots.get(parsedId)
    if (!snapshot) {
      snapshot = this.readSnapshotFromDisk(parsedId)
      this.snapshots.set(parsedId, snapshot)
      // Why: a failed read must be retried, not cached.
      void snapshot.catch(() => this.snapshots.delete(parsedId))
    }
    return snapshot
  }

  private async readSnapshotFromDisk(
    sourceId: string
  ): Promise<PluginMarketplaceCachedSnapshot | null> {
    return (
      (await this.readSnapshotFile(this.snapshotPath(sourceId), sourceId, cachedSnapshotSchema)) ??
      (await this.readSnapshotFile(
        this.releaseSnapshotPath(sourceId),
        sourceId,
        releaseSnapshotSchema
      )) ??
      (await this.readSnapshotFile(
        this.legacySnapshotPath(sourceId),
        sourceId,
        legacySnapshotSchema
      ))
    )
  }

  private async readSnapshotFile<T extends { sourceId: string }>(
    path: string,
    sourceId: string,
    schema: z.ZodType<T>
  ): Promise<T | null> {
    try {
      const parsed = schema.parse(JSON.parse(await readBoundedText(path, SNAPSHOT_FILE_MAX_BYTES)))
      if (parsed.sourceId !== sourceId) {
        throw new Error('marketplace snapshot source identity does not match its cache path')
      }
      return parsed
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return null
      }
      throw new Error(
        `marketplace snapshot is invalid: ${error instanceof Error ? error.message : String(error)}`
      )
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
      throw new Error(
        `marketplace sources are invalid: ${error instanceof Error ? error.message : String(error)}`
      )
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
    return join(this.snapshotDirectory, `${sourceId}.v3.json`)
  }

  private releaseSnapshotPath(sourceId: string): string {
    return join(this.snapshotDirectory, `${sourceId}.v2.json`)
  }

  private snapshotPaths(sourceId: string): string[] {
    return [
      this.snapshotPath(sourceId),
      this.releaseSnapshotPath(sourceId),
      this.legacySnapshotPath(sourceId)
    ]
  }

  private legacySnapshotPath(sourceId: string): string {
    return join(this.snapshotDirectory, `${sourceId}.json`)
  }
}
