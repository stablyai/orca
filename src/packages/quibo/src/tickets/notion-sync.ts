import type { BoardTicketStore, BoardColumn } from './board-tickets'

export type NotionBucket = 'todo' | 'in_progress' | 'done'

/** Structural subset of the repo's NotionTask, so core does not import app code. */
export type NotionSyncTask = {
  id: string
  title: string
  url: string
  bucket: NotionBucket | null
  assignees: string[]
  priority: string | null
  lastEditedTime: string | null
}

export type NotionSyncClient = {
  listTasks(cursor?: string): Promise<{ tasks: NotionSyncTask[]; nextCursor: string | null }>
}

const BUCKET_COLUMN: Record<NotionBucket, BoardColumn> = {
  todo: 'queued',
  in_progress: 'in-progress',
  done: 'done'
}

const MAX_PAGES = 20

export function columnForBucket(bucket: NotionBucket | null): BoardColumn {
  return bucket ? BUCKET_COLUMN[bucket] : 'queued'
}

/** Pull every Notion task onto the board. Read-only against Notion. */
export async function syncNotionToBoard(
  client: NotionSyncClient,
  store: BoardTicketStore,
  now: () => Date = () => new Date()
): Promise<{ added: number; updated: number }> {
  const tasks: NotionSyncTask[] = []
  let cursor: string | undefined
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await client.listTasks(cursor)
    tasks.push(...result.tasks)
    if (!result.nextCursor) {
      break
    }
    cursor = result.nextCursor
  }
  return store.upsertSynced(
    tasks.map((task) => ({
      externalId: task.id,
      url: task.url || null,
      title: task.title,
      column: columnForBucket(task.bucket),
      assignees: task.assignees,
      priority: task.priority,
      updatedAt: task.lastEditedTime ?? now().toISOString()
    }))
  )
}
