import { parseClaudeLinearPage } from './claude-linear-output'
import type { ClaudeLinearCall } from './claude-linear-session'

const PAGE_SIZE = 50
/** Stops a filter that matches almost nothing, or a server that ignores `skip`; `hasMore` then stays true. */
const PAGES_MAX = 20
const RETRIEVE_MAX = 10

export async function readClaudeLinearPages<T extends { id: string }>(
  call: ClaudeLinearCall,
  tool: Parameters<ClaudeLinearCall>[0],
  args: Record<string, unknown>,
  key: string,
  parseRow: (row: Record<string, unknown>) => T[],
  max = Number.POSITIVE_INFINITY,
  keep: (items: T[]) => Promise<T[]> = async (items) => items
): Promise<{ items: T[]; hasMore: boolean }> {
  // By id, because an item that changes between two pages can appear on both.
  const found = new Map<string, T>()
  let skip = 0
  for (let page = 1; ; page += 1) {
    const window = { skip, limit: Math.min(PAGE_SIZE, max - found.size) }
    const reply = parseClaudeLinearPage(
      await call(tool, { ...args, ...window }),
      key,
      parseRow,
      window
    )
    for (const item of await keep(reply.items)) {
      found.set(item.id, item)
    }
    skip += reply.rowCount
    if (!reply.hasMore || reply.rowCount === 0 || found.size >= max || page >= PAGES_MAX) {
      return {
        items: [...found.values()].slice(0, max),
        hasMore: reply.hasMore || found.size > max
      }
    }
  }
}

/** Linear leaves out ids it does not know, so the reply can be shorter than `ids`. */
export async function retrieveClaudeLinearEntities(
  call: ClaudeLinearCall,
  type: 'CustomView' | 'Project' | 'Team' | 'WorkflowState',
  ids: string[],
  select: Record<string, unknown>
): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = []
  for (let at = 0; at < ids.length; at += RETRIEVE_MAX) {
    const reply = await call('RetrieveEntities', {
      entities: ids.slice(at, at + RETRIEVE_MAX).map((id) => ({ type, id })),
      selectByType: { [type]: select }
    })
    rows.push(...parseClaudeLinearPage(reply, 'entities', (row) => [row]).items)
  }
  return rows
}
