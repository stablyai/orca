import { createReadStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { PLUGIN_COMMIT_PATTERN } from '../../../shared/plugins/installation/plugin-install-lockfile'
import {
  pluginMarketplaceGitSourceSchema,
  pluginMarketplaceListingSchema,
  pluginMarketplaceSchema
} from '../../../shared/plugins/catalog/plugin-marketplace'
import { writePluginFileAtomically } from '../installation/plugin-atomic-file-write'

export const PLUGIN_MARKETPLACE_SOURCE_ID_PATTERN = /^[0-9a-f]{32}$/

export const sourceIdSchema = lazyZodSchema(() =>
  z.string().regex(PLUGIN_MARKETPLACE_SOURCE_ID_PATTERN)
)
const marketplaceCommitSchema = lazyZodSchema(() => z.string().regex(PLUGIN_COMMIT_PATTERN))
const fetchedAtSchema = lazyZodSchema(() => z.number().finite().nonnegative())
const snapshotFields = {
  sourceId: sourceIdSchema,
  source: pluginMarketplaceGitSourceSchema,
  marketplaceCommit: marketplaceCommitSchema,
  fetchedAt: fetchedAtSchema
}
// Why two cache keys: builds that predate release records parse `<id>.json` strictly, so a
// downgrade must find only v1-shaped data there and refetch rather than fail.
export const legacySnapshotSchema = lazyZodSchema(() =>
  z.strictObject({
    schemaVersion: z.literal(1),
    ...snapshotFields,
    marketplace: pluginMarketplaceSchema
  })
)
export const releaseSnapshotSchema = lazyZodSchema(() =>
  z.strictObject({
    schemaVersion: z.literal(2),
    ...snapshotFields,
    marketplace: pluginMarketplaceListingSchema
  })
)
// Why v3: v2 builds spent the catalog image budget in catalog order, so a large catalog's later
// cards lost covers that fit. Only a v3 snapshot may skip an unchanged commit; a v2 one re-extracts.
export const cachedSnapshotSchema = lazyZodSchema(() =>
  z.strictObject({
    schemaVersion: z.literal(3),
    ...snapshotFields,
    marketplace: pluginMarketplaceListingSchema
  })
)

export type PluginMarketplaceCachedSnapshot =
  | z.infer<typeof cachedSnapshotSchema>
  | z.infer<typeof releaseSnapshotSchema>
  | z.infer<typeof legacySnapshotSchema>

export async function readBoundedText(path: string, limit: number): Promise<string> {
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

export async function writeAtomicJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writePluginFileAtomically(path, `${JSON.stringify(value, null, 2)}\n`)
}
