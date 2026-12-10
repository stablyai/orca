import { useMemo } from 'react'
import { useAppStore } from '@/store'
import {
  getProjectGroupHeaderDragBucketKey,
  type ProjectGroupHeaderDragItem
} from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import {
  botSidebarFolderKey,
  buildBotSidebarFolderRows,
  type BotSidebarFolderRow,
  type BotSidebarFolderState
} from '../../../../shared/bots/bot-sidebar-folders'
import {
  summarizeBotPreview,
  type BotPreviewFacts
} from '../../../../shared/bots/bot-collapsed-preview'
import { useBotSidebarFolders } from './bot-sidebar-folder-store'

type Entry = { id: string } & (
  | { kind: 'bot'; bot: { name: string } }
  | { kind: 'group'; group: { name: string } }
)

const nameOf = (entry: Entry): string => (entry.kind === 'bot' ? entry.bot.name : entry.group.name)

type Drag = {
  idsByBucket: Map<string, string[]>
  itemById: Map<string, ProjectGroupHeaderDragItem>
  /** Each row's bucket and index in it, for its drag frame. */
  placeById: Map<string, { bucket: string; index: number }>
}

function emptyDrag(): Drag {
  return { idsByBucket: new Map(), itemById: new Map(), placeById: new Map() }
}

function place(drag: Drag, id: string, item: ProjectGroupHeaderDragItem): void {
  drag.itemById.set(id, item)
  const bucket = getProjectGroupHeaderDragBucketKey(item, drag.itemById)
  const ids = drag.idsByBucket.get(bucket) ?? []
  drag.placeById.set(id, { bucket, index: ids.length })
  ids.push(id)
  drag.idsByBucket.set(bucket, ids)
}

/** The list's rows with folders, each folder's summary, and the reorder buckets (top level, per folder). */
export function useBotSidebarFolderRows<E extends Entry>(
  entries: readonly E[],
  /** Every row in saved (Manual) order: Sticky folders keep the top level in it. */
  allEntries: readonly Entry[],
  factsById: ReadonlyMap<string, BotPreviewFacts>
): {
  state: BotSidebarFolderState
  rows: BotSidebarFolderRow<E>[]
  summaries: Map<string, ReturnType<typeof summarizeBotPreview>>
  entryDrag: Drag
  hasLooseRows: boolean
} {
  const state = useBotSidebarFolders()
  const sortBy = useAppStore((s) => s.botSidebarView.sortBy)
  const collapsedGroups = useAppStore((s) => s.collapsedGroups)
  const savedIds = useMemo(() => allEntries.map(({ id }) => id), [allEntries])
  return useMemo(() => {
    // Entries come in the chosen sort's order; Name also ranks folders by their own names.
    const sort =
      sortBy === 'manual'
        ? ({ kind: 'manual' } as const)
        : sortBy === 'name'
          ? ({ kind: 'name', nameOf, savedIds } as const)
          : ({ kind: 'list', savedIds } as const)
    const rows = buildBotSidebarFolderRows<E>(
      entries,
      state,
      (id) => collapsedGroups.has(botSidebarFolderKey(id)),
      sort
    )
    const summaries = new Map<string, ReturnType<typeof summarizeBotPreview>>()
    const entryDrag = emptyDrag()
    let hasLooseRows = false
    for (const row of rows) {
      if (row.kind === 'folder') {
        summaries.set(
          row.folder.id,
          summarizeBotPreview(row.members.flatMap((entry) => factsById.get(entry.id) ?? []))
        )
        // In the top level with the loose rows; its bots' bucket names this row as their parent.
        place(entryDrag, row.id, { parentGroupId: null, tabOrder: -1 })
        continue
      }
      if (row.folderId === null) {
        hasLooseRows = true
      }
      place(entryDrag, row.id, {
        parentGroupId: row.folderId === null ? null : botSidebarFolderKey(row.folderId),
        // No order matches, so a drop reports every row of its list and one host-wide order is saved.
        tabOrder: -1
      })
    }
    return { state, rows, summaries, entryDrag, hasLooseRows }
  }, [entries, state, collapsedGroups, factsById, sortBy, savedIds])
}
