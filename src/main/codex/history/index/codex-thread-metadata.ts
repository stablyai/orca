import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'

export const codexThreadMetadataSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    rolloutPath: z.string(),
    cwd: z.string(),
    title: z.string().nullable(),
    updatedAtMs: z.number()
  })
)

export type CodexThreadMetadata = z.infer<typeof codexThreadMetadataSchema>

/** Codex also stores the opening prompt in title when the user has not named the thread. */
export function codexThreadMetadataProjection(rows: readonly unknown[]): string | null {
  const columns = new Set(
    rows.map((row) => (row && typeof row === 'object' && 'name' in row ? row.name : null))
  )
  if (!columns.has('rollout_path') || !columns.has('cwd') || !columns.has('updated_at')) {
    return null
  }
  const name = columns.has('name') ? "NULLIF(trim(name), '')" : 'NULL'
  const prompts = ['first_user_message', 'preview'].filter((column) => columns.has(column))
  const named =
    columns.has('title') && prompts.length
      ? `CASE WHEN ${prompts.map((column) => `trim(title) IS NOT trim(${column})`).join(' AND ')} THEN title END`
      : 'NULL'
  const updated = columns.has('updated_at_ms')
    ? 'coalesce(updated_at_ms, updated_at * 1000)'
    : 'updated_at * 1000'
  return `id, rollout_path AS rolloutPath, cwd, coalesce(${name}, ${named}) AS title, ${updated} AS updatedAtMs`
}
