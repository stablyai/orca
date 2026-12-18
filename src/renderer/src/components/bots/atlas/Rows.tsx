import { useLayoutEffect, useEffectEvent, type RefCallback, type ReactNode } from 'react'
import { BotSidebarVirtualRows } from '../BotSidebarVirtualRows'
import type { BotSidebarEntryDrag } from '../BotSidebarDragFrame'
import type { useBotSidebarReorder } from '../use-bot-sidebar-reorder'
import { AtlasFolder, AtlasProvider, type Entry, type useAtlas } from './Atlas'

export function useAtlasReveal(
  reveal: (key?: string) => void,
  rename: string | null,
  request?: { target: { entryKey: string } } | null
) {
  const open = useEffectEvent(reveal)
  useLayoutEffect(() => {
    open(rename ?? request?.target.entryKey)
  }, [rename, request])
}

export function AtlasRows<T extends Entry>({
  atlas,
  getPendingEntry,
  drag,
  draggable,
  windowDrag,
  revealId,
  previewId,
  renderEntry
}: {
  atlas: ReturnType<typeof useAtlas<T>>
  getPendingEntry?: () => Promise<unknown> | null
  drag: ReturnType<typeof useBotSidebarReorder>
  draggable: boolean
  windowDrag: boolean
  revealId?: string
  previewId?: string
  renderEntry: (
    entry: T,
    drag: BotSidebarEntryDrag | undefined,
    fallback: ReactNode,
    previewRef?: RefCallback<HTMLDivElement>
  ) => ReactNode
}) {
  return (
    <AtlasProvider value={atlas.context}>
      <BotSidebarVirtualRows
        entries={atlas.rows}
        getPendingEntry={getPendingEntry}
        draggingId={drag.state.draggingGroupId}
        revealId={revealId}
        previewId={previewId}
        renderEntry={(entry, index, fallback, previewRef) => {
          if (entry.kind === 'atlas') {
            return <AtlasFolder row={entry} />
          }
          const entryDrag: BotSidebarEntryDrag | undefined =
            !atlas.enabled && (draggable || (windowDrag && entry.kind === 'bot'))
              ? {
                  index,
                  dragging: drag.state.draggingGroupId === entry.id,
                  settling: drag.state.draggingGroupId !== null,
                  offset: drag.offsets?.get(entry.id) ?? 0,
                  onPointerDown: (event) => drag.onHandlePointerDown(event, entry.id)
                }
              : undefined
          return atlas.wrap(entry, renderEntry(entry, entryDrag, fallback, previewRef))
        }}
      />
    </AtlasProvider>
  )
}
