import { createHash } from 'node:crypto'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { vibeMetadataFile } from '../../native-chat/transcript-history/mistral-vibe/vibe-metadata-file'
import { isVibeObject } from '../../native-chat/transcript-history/mistral-vibe/vibe-wire-values'
import { parseVibeSessionTotals } from './session-reader'

const entrySchema = lazyZodSchema(() =>
  z.object({
    session_id: z.string().min(1),
    session: z.object({
      id: z.string(),
      createdAt: z.number(),
      updatedAt: z.number(),
      tokenUsage: z.unknown()
    }),
    metadata: z.object({ cwd: z.string().nullable(), active_model: z.string().nullish() }),
    key: z.object({
      current_sha256: z.string().regex(/^[a-f0-9]{64}$/),
      journal_path: z.string().regex(/^journal\/[0-9]{16}\.jsonl$/),
      journal_size: z.number().int().safe().nonnegative(),
      journal_mtime_ns: z.string().regex(/^\d+$/)
    })
  })
)
type Entry = z.infer<typeof entrySchema>

export function vibeRecoveryJournalName(sequence: unknown): string | undefined {
  if (typeof sequence === 'number' && Number.isSafeInteger(sequence) && sequence >= 0) {
    return `${String(sequence + 1).padStart(16, '0')}.jsonl`
  }
  return undefined
}

function parseCatalog(bytes: Buffer | null) {
  const entries = new Map<string, Entry | null>()
  if (!bytes) {
    return entries
  }
  try {
    const doc: unknown = JSON.parse(bytes.toString('utf8'))
    if (!isVibeObject(doc) || doc.catalog_version !== 1 || !Array.isArray(doc.entries)) {
      return entries
    }
    for (const raw of doc.entries) {
      const row = entrySchema.safeParse(raw)
      if (row.success && row.data.session_id === row.data.session.id) {
        const id = row.data.session_id
        entries.set(id, entries.has(id) ? null : row.data)
      }
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error
    }
  }
  return entries
}

/** The Vibe 2.x catalogue is a cache of CURRENT plus its recovery journal. */
export async function vibeSessionCatalog(root: string) {
  const file = await vibeMetadataFile(root, '.session-index.json', 16 * 1024 * 1024)
  if (!file) {
    return null
  }
  let entries: ReturnType<typeof parseCatalog> | undefined
  async function reading(directory: string) {
    const row = entries?.get(basename(directory))
    if (!row) {
      return null
    }
    const id = row.session_id
    const pointer = await vibeMetadataFile(directory, 'CURRENT', 64 * 1024)
    const bytes = await pointer?.read()
    if (!bytes) {
      return undefined
    }
    if (createHash('sha256').update(bytes).digest('hex') !== row.key.current_sha256) {
      return null
    }
    let current: unknown
    try {
      current = JSON.parse(bytes.toString('utf8'))
    } catch {
      return null
    }
    if (
      !isVibeObject(current) ||
      current.store_format !== 'mistral.vibe.unified-session-store/v1' ||
      current.session_id !== id
    ) {
      return null
    }
    const journal = vibeRecoveryJournalName(current.snapshot_sequence)
    if (!journal || row.key.journal_path !== `journal/${journal}`) {
      return null
    }
    const source = await vibeMetadataFile(
      join(directory, 'journal'),
      journal,
      Number.MAX_SAFE_INTEGER
    )
    if (!source) {
      return undefined
    }
    if (
      Number(source.stat.size) !== row.key.journal_size ||
      String(source.stat.mtimeNs) !== row.key.journal_mtime_ns
    ) {
      return null
    }
    return parseVibeSessionTotals(
      row.session,
      id,
      row.metadata.cwd,
      row.metadata.active_model ?? null
    )
  }
  return {
    revision: file.revision,
    async entry(directory: string) {
      if (!entries) {
        const bytes = await file.read()
        if (!bytes) {
          return undefined
        }
        entries = parseCatalog(bytes)
      }
      const result = await reading(directory)
      return result === undefined ? undefined : { revision: file.revision, reading: result }
    }
  }
}
