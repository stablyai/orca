import {
  getProjectGroupHeaderDragBucketKey,
  ROOT_PROJECT_GROUP_HEADER_BUCKET,
  type ProjectGroupHeaderDragItem
} from '@/components/sidebar/worktree-list/drag/project-group-header-drop'

// Groups reorder among groups and bots in no group among themselves; members keep the room's order.
// The shared header drag finds a row's siblings by its parent, so ungrouped bots name one of their own.
const UNGROUPED_BOTS_PARENT = 'bots:ungrouped'

type DragRow =
  | { kind: 'group'; id: string; group: { sidebarOrder?: number } }
  | { kind: 'bot'; id: string; bot: { sidebarOrder?: number } }

export type BotSidebarDragBuckets = {
  idsByBucket: Map<string, string[]>
  itemById: Map<string, ProjectGroupHeaderDragItem>
  /** Each row's bucket and index among its siblings there, as its drag frame names them. */
  placeById: Map<string, { bucket: string; index: number }>
}

export function getBotSidebarDragBuckets(rows: readonly DragRow[]): BotSidebarDragBuckets {
  const itemById = new Map<string, ProjectGroupHeaderDragItem>([
    [UNGROUPED_BOTS_PARENT, { parentGroupId: null, tabOrder: -1 }]
  ])
  const ungroupedBucket = getProjectGroupHeaderDragBucketKey(
    { parentGroupId: UNGROUPED_BOTS_PARENT },
    itemById
  )
  const idsByBucket = new Map<string, string[]>()
  const placeById = new Map<string, { bucket: string; index: number }>()
  for (const row of rows) {
    const bucket = row.kind === 'group' ? ROOT_PROJECT_GROUP_HEADER_BUCKET : ungroupedBucket
    let ids = idsByBucket.get(bucket)
    if (!ids) {
      ids = []
      idsByBucket.set(bucket, ids)
    }
    placeById.set(row.id, { bucket, index: ids.length })
    ids.push(row.id)
    // An entry never placed takes no order, so the first drop writes one for every entry.
    itemById.set(row.id, {
      parentGroupId: row.kind === 'group' ? null : UNGROUPED_BOTS_PARENT,
      tabOrder: (row.kind === 'group' ? row.group : row.bot).sidebarOrder ?? -1
    })
  }
  return { idsByBucket, itemById, placeById }
}
