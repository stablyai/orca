import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { readOpenCodeDatabase } from '../../ai-vault/scanners/opencode/sqlite/session-scanner-opencode-sqlite-open'
import { extractModelId } from '../../ai-vault/scanners/opencode2/session-scanner-opencode2-sqlite'
import { columnExists, tableExists } from '../../opencode-usage/schema-helpers'
import {
  SESSION_TOKEN_COLUMNS,
  sessionTokenTotal
} from '../../opencode-usage/opencode-usage-row-queries'
import type { OpenCodeChildFacts, OpenCodeChildFactsQuery } from '../opencode-child-facts-result'

// Another program's database: a column can hold any type, and an unusable total is just absent.
const tokenCount = lazyZodSchema(() => z.number().catch(0))
const rowSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    model: z.string().nullable().catch(null),
    tokens_input: tokenCount,
    tokens_output: tokenCount,
    tokens_reasoning: tokenCount,
    tokens_cache_read: tokenCount,
    tokens_cache_write: tokenCount
  })
)
const variantSchema = lazyZodSchema(() => z.object({ variant: z.string() }))

/** The effort picked for the model; `default` is OpenCode's own and says nothing. */
function chosenEffort(model: string | null): string | undefined {
  try {
    const variant = variantSchema.safeParse(JSON.parse(model ?? '')).data?.variant
    return variant === 'default' ? undefined : variant
  } catch {
    // A bare model ID names no variant.
    return undefined
  }
}

export function readOpenCodeChildFacts(query: OpenCodeChildFactsQuery): OpenCodeChildFacts[] {
  return readOpenCodeDatabase({
    dbPath: query.dbPath,
    read: (db) => {
      if (
        !tableExists(db, 'session_v2') ||
        !['id', 'model'].every((column) => columnExists(db, 'session_v2', column))
      ) {
        return []
      }
      // OpenCode can leave a session's model empty; its latest reply that has one names it.
      const hasMessages =
        tableExists(db, 'session_message') &&
        ['session_id', 'seq', 'type', 'data'].every((column) =>
          columnExists(db, 'session_message', column)
        )
      const ownModel = `NULLIF(TRIM(s.model), '')`
      const model = hasMessages
        ? `COALESCE(${ownModel}, (SELECT json_extract(m.data, '$.model') FROM session_message m
            WHERE m.session_id = s.id AND m.type = 'assistant'
              AND CASE WHEN json_valid(m.data) THEN json_extract(m.data, '$.model') END IS NOT NULL
            ORDER BY m.seq DESC LIMIT 1))`
        : ownModel
      const tokens = SESSION_TOKEN_COLUMNS.map((column) =>
        columnExists(db, 'session_v2', column) ? `s.${column}` : `0 AS ${column}`
      )
      const rows: unknown[] = db
        .prepare(
          `SELECT s.id, ${model} AS model, ${tokens.join(', ')}
          FROM session_v2 s WHERE s.id IN (SELECT value FROM json_each(?))`
        )
        .all(JSON.stringify(query.sessionIds))
      return rows.flatMap((raw) => {
        const row = rowSchema.safeParse(raw).data
        if (!row) {
          return []
        }
        const modelId = extractModelId(row.model)
        const effort = chosenEffort(row.model)
        const totalTokens = sessionTokenTotal(row)
        return [
          {
            sessionId: row.id,
            ...(modelId ? { model: modelId } : {}),
            ...(effort ? { effort } : {}),
            ...(Number.isSafeInteger(totalTokens) && totalTokens > 0 ? { totalTokens } : {})
          }
        ]
      })
    }
  })
}
