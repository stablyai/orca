import { useMemo, type RefObject } from 'react'
import { callBotRpc } from '@/lib/bot-hosts'
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import {
  getProjectGroupHeaderDragBucketKey,
  type ProjectGroupHeaderDragItem
} from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { toast } from 'sonner'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { botErrorMessage } from './bot-presentation'
import { updateBot } from '@/lib/bot-catalog'
import type { getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'

type Entries = ReturnType<typeof getHostKeyedBotSidebarEntries>

// A drag only permutes the saved slots of visible siblings in the same section.
function dragLayout(entries: Entries | null, saved: Entries, favorites: ReadonlySet<string>) {
  const items = new Map<string, ProjectGroupHeaderDragItem>()
  const buckets = new Map<string, string[]>()
  const slots = new Map<string, number[]>()
  const positions = new Map<string, { bucket: string; index: number }>()
  const byId = new Map<string, { entry: Entries[number]; index: number }>()
  if (!entries) {
    return { items, buckets, slots, positions, byId }
  }
  saved.forEach((entry, index) => byId.set(entry.id, { entry, index }))
  // The projects drag identifies sibling sets by their parent. A host-qualified row key always has a slash.
  items.set('favorites', { parentGroupId: null, tabOrder: -1 })
  for (const entry of entries) {
    const parentGroupId = favorites.has(entry.id) ? 'favorites' : null
    const bucket = getProjectGroupHeaderDragBucketKey({ parentGroupId })
    const ids = buckets.get(bucket) ?? []
    const orders = slots.get(bucket) ?? []
    const index = ids.length
    const owner = entry.kind === 'bot' ? entry.bot : entry.group
    // A new row above the saved rows shifts their indexes but does not own a rank yet.
    const order = Math.max(
      owner.sidebarOrder ?? byId.get(entry.id)!.index,
      (orders.at(-1) ?? -1) + 1
    )
    items.set(entry.id, { parentGroupId, tabOrder: owner.sidebarOrder === order ? index : -1 })
    positions.set(entry.id, { bucket, index })
    ids.push(entry.id)
    orders.push(order)
    buckets.set(bucket, ids)
    slots.set(bucket, orders)
  }
  return { items, buckets, slots, positions, byId }
}

export function useBotSidebarDrag(
  entries: Entries | null,
  saved: Entries,
  favorites: ReadonlySet<string>,
  listRef: RefObject<HTMLDivElement | null>
) {
  const layout = useMemo(() => dragLayout(entries, saved, favorites), [entries, saved, favorites])
  const drag = useFloatingProjectGroupHeaderDrag({
    sidebarProjectGroupHeaderIdsByBucket: layout.buckets,
    projectGroupById: layout.items,
    onCommitProjectGroupTabOrder: (id, index) => {
      const position = layout.positions.get(id)
      const sidebarOrder = position && layout.slots.get(position.bucket)?.[index]
      if (sidebarOrder === undefined) {
        return
      }
      const entry = layout.byId.get(id)?.entry
      // A disconnected server's rows keep their place; a first drop doesn't write to them.
      if (
        !entry ||
        readBotHostState((entry.kind === 'bot' ? entry.bot : entry.group).hostId) !== 'live'
      ) {
        return
      }
      const write =
        entry.kind === 'group'
          ? callBotRpc(entry.group, 'bots.groups.reorder', {
              groupId: entry.group.id,
              sidebarOrder
            })
          : updateBot(entry.bot, { sidebarOrder })
      write.catch((error: unknown) => toast.error(botErrorMessage(error)))
    },
    getScrollContainer: () => listRef.current
  })
  return { ...drag, position: (id: string) => layout.positions.get(id)! }
}
