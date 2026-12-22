import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { readOpenCodeDatabase } from '../../ai-vault/scanners/opencode/sqlite/session-scanner-opencode-sqlite-open'
import { columnExists, tableExists } from '../../opencode-usage/schema-helpers'
import {
  sessionTokenTotal,
  type OpenCodeSessionTokens
} from '../../opencode-usage/opencode-usage-row-queries'
import type { OpenCodeChildFacts, OpenCodeChildFactsQuery } from '../opencode-child-facts-result'

const TOKEN_COLUMNS = [
  'tokens_input',
  'tokens_output',
  'tokens_reasoning',
  'tokens_cache_read',
  'tokens_cache_write'
]

const modelSchema = lazyZodSchema(() =>
  z.object({ id: z.string().min(1), variant: z.string().optional().catch(undefined) })
)

function parseModel(json: unknown): z.infer<typeof modelSchema> | undefined {
  if (typeof json !== 'string') {
    return undefined
  }
  try {
    return modelSchema.safeParse(JSON.parse(json)).data
  } catch {
    // An unreadable model still leaves the token total.
    return undefined
  }
}

export function readOpenCodeChildFacts(query: OpenCodeChildFactsQuery): OpenCodeChildFacts[] {
  return readOpenCodeDatabase({
    dbPath: query.dbPath,
    read: (db) => {
      if (
        !tableExists(db, 'session_v2') ||
        !['id', 'model', ...TOKEN_COLUMNS].every((column) => columnExists(db, 'session_v2', column))
      ) {
        return []
      }
      // OpenCode can leave a session's model empty; its latest reply names the one it ran on.
      const hasMessages =
        tableExists(db, 'session_message') &&
        ['session_id', 'seq', 'type', 'data'].every((column) =>
          columnExists(db, 'session_message', column)
        )
      const model = hasMessages
        ? `COALESCE(s.model, (SELECT json_extract(m.data, '$.model') FROM session_message m
            WHERE m.session_id = s.id AND m.type = 'assistant' AND json_valid(m.data)
            ORDER BY m.seq DESC LIMIT 1))`
        : 's.model'
      const rows = db
        .prepare(
          `SELECT s.id, ${model} AS model, ${TOKEN_COLUMNS.map((column) => `s.${column}`).join(', ')}
          FROM session_v2 s WHERE s.id IN (SELECT value FROM json_each(?))`
        )
        .all(JSON.stringify(query.sessionIds)) as (OpenCodeSessionTokens & {
        id: string
        model: unknown
      })[]
      return rows.map((row) => {
        const chosen = parseModel(row.model)
        const effort = chosen?.variant === 'default' ? undefined : chosen?.variant
        const totalTokens = sessionTokenTotal(row)
        return {
          sessionId: row.id,
          ...(chosen ? { model: chosen.id } : {}),
          ...(effort ? { effort } : {}),
          ...(Number.isSafeInteger(totalTokens) && totalTokens > 0 ? { totalTokens } : {})
        }
      })
    }
  })
}
