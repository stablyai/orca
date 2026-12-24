import type { NotionListTasksResult } from '../../../../../shared/notion/notion-tasks'

type Listed = Extract<NotionListTasksResult, { ok: true }>

/** Reads again as many tasks as are shown; null when a page fails, so the shown ones stay. */
export async function refreshNotionTaskPages(
  readPage: (cursor: string | null) => Promise<NotionListTasksResult>,
  shown: number
): Promise<Listed | null> {
  const first = await readPage(null)
  if (!first.ok) {
    return null
  }
  let all = first
  while (all.nextCursor && all.tasks.length < shown) {
    const next = await readPage(all.nextCursor)
    if (!next.ok) {
      return null
    }
    all = { ...next, tasks: [...all.tasks, ...next.tasks] }
  }
  return all
}
