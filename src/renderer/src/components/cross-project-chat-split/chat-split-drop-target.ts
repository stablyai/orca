import { useAppStore } from '@/store'
import { resolveDropZone } from '../tab-group/drag/tab-drop-zone'
import type { TabDropZone } from '../tab-group/drag/tab-drag-data'
import {
  resolveChatSplitTab,
  sameChatSplitReference,
  type ChatSplitReference
} from './chat-split-reference'
import { useChatSplitStore } from './chat-split-state'
import { focusChatSplitPane } from './chat-split-activation'

export type ChatSplitDropTarget = {
  id: string
  zone: TabDropZone
  rect: DOMRect
  reference: ChatSplitReference
}

export function resolveChatSplitDropTarget(
  reference: ChatSplitReference,
  id: string,
  rect: DOMRect,
  point: { x: number; y: number }
): ChatSplitDropTarget | null {
  if (!resolveChatSplitTab(useAppStore.getState(), reference)) {
    return null
  }
  const split = useChatSplitStore.getState().snapshot
  const pane = split.panes.find((pane) => pane.id === id)
  if (!pane) {
    return null
  }
  const zone = pane.reference ? resolveDropZone(rect, point) : 'center'
  if (
    split.panes.some(
      (other) =>
        sameChatSplitReference(other.reference, reference) && (zone !== 'center' || other.id !== id)
    )
  ) {
    return null
  }
  return { id, zone, rect, reference }
}

export function commitChatSplitDrop(drop: ChatSplitDropTarget): void {
  const store = useChatSplitStore.getState()
  const id =
    drop.zone === 'center'
      ? store.placeChat(drop.reference, drop.id)
      : store.addPane(drop.id, drop.zone, drop.reference)
  if (id) {
    focusChatSplitPane(id)
  }
}
