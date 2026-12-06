import { create } from 'zustand'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import {
  buildSplitNode,
  replaceLeaf,
  removeGroupLayoutLeaf,
  updateSplitRatio
} from '../../../../shared/workspace-layout/tab-groups/tab-group-layout-tree'
import { chatSplitGrid } from './chat-split-layout'
import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  parseChatSplitState,
  sameChatSplitReference,
  type ChatSplitReference,
  type ChatSplitSnapshot
} from './chat-split-snapshot'

const STORAGE_KEY = 'orca.cross-project-chat-split.v2'
const DEFAULT_SNAPSHOT: ChatSplitSnapshot = {
  version: 2,
  enabled: false,
  focusedPane: 'pane-0',
  panes: [
    { id: 'pane-0', reference: null },
    { id: 'pane-1', reference: null }
  ],
  layout: chatSplitGrid(['pane-0', 'pane-1']),
  catalogOpen: false,
  maximizedPane: null
}

function readSnapshot(): ChatSplitSnapshot {
  try {
    return (
      parseChatSplitState(localStorage.getItem(STORAGE_KEY)) ??
      parseChatSplitState(localStorage.getItem('orca.cross-project-chat-split.v1')) ??
      DEFAULT_SNAPSHOT
    )
  } catch {
    return DEFAULT_SNAPSHOT
  }
}

type ChatSplitState = {
  snapshot: ChatSplitSnapshot
  update: (patch: Partial<Omit<ChatSplitSnapshot, 'version'>>) => void
  setPane: (id: string, reference: ChatSplitReference | null) => void
  setPaneCount: (count: number) => void
  addPane: (
    besideId: string,
    side: 'left' | 'right' | 'up' | 'down',
    reference: ChatSplitReference | null
  ) => string | null
  removePane: (id: string) => void
  setRatio: (path: string[], ratio: number, layout: TabGroupLayoutNode) => void
  toggleMaximize: (id: string) => void
  placeChat: (reference: ChatSplitReference, paneId?: string) => string | null
}

export const useChatSplitStore = create<ChatSplitState>((set, get) => ({
  snapshot: readSnapshot(),
  update: (patch) => {
    const snapshot = { ...get().snapshot, ...patch }
    if (
      snapshot.maximizedPane &&
      (snapshot.focusedPane !== snapshot.maximizedPane ||
        !snapshot.panes.some((pane) => pane.id === snapshot.maximizedPane))
    ) {
      snapshot.maximizedPane = null
    }
    if (!parseChatSplitState(JSON.stringify(snapshot))) {
      return
    }
    set({ snapshot })
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot))
    } catch (error) {
      console.warn('[chat-split] Could not save the split view:', error)
    }
  },
  setPane: (id, reference) =>
    get().update({
      panes: get().snapshot.panes.map((pane) => (pane.id === id ? { ...pane, reference } : pane)),
      ...(!reference && get().snapshot.maximizedPane === id ? { maximizedPane: null } : {})
    }),
  setPaneCount: (count) => {
    if (!Number.isSafeInteger(count) || count < 1) {
      return
    }
    const snapshot = get().snapshot
    const occupiedCount = snapshot.panes.filter((pane) => pane.reference).length
    const targetCount = Math.max(count, occupiedCount)
    let emptySlots = targetCount - occupiedCount
    const panes = snapshot.panes.filter((pane) => {
      if (pane.reference) {
        return true
      }
      return emptySlots-- > 0
    })
    while (panes.length < targetCount) {
      panes.push({ id: createNonSecureContextUuid(), reference: null })
    }
    get().update({
      panes,
      maximizedPane: null,
      layout: chatSplitGrid(panes.map((pane) => pane.id)),
      focusedPane: panes.some((pane) => pane.id === snapshot.focusedPane)
        ? snapshot.focusedPane
        : panes[0]!.id
    })
  },
  addPane: (besideId, side, reference) => {
    const snapshot = get().snapshot
    if (
      !snapshot.panes.some((pane) => pane.id === besideId) ||
      (reference &&
        snapshot.panes.some((pane) => sameChatSplitReference(pane.reference, reference)))
    ) {
      return null
    }
    const id = createNonSecureContextUuid()
    get().update({
      panes: [...snapshot.panes, { id, reference }],
      layout: replaceLeaf(
        snapshot.layout,
        besideId,
        buildSplitNode(
          besideId,
          id,
          side === 'left' || side === 'right' ? 'horizontal' : 'vertical',
          side === 'left' || side === 'up' ? 'first' : 'second'
        )
      ),
      focusedPane: id,
      maximizedPane: null
    })
    return get().snapshot.panes.some((pane) => pane.id === id) ? id : null
  },
  removePane: (id) => {
    const snapshot = get().snapshot
    const panes = snapshot.panes.filter((pane) => pane.id !== id)
    const layout = removeGroupLayoutLeaf(snapshot.layout, id)
    if (panes.length === 0) {
      get().setPane(id, null)
      return
    }
    if (!layout) {
      return
    }
    get().update({
      panes,
      layout,
      focusedPane: snapshot.focusedPane === id ? panes[0]!.id : snapshot.focusedPane
    })
  },
  setRatio: (path, ratio, layout) => {
    if (get().snapshot.layout !== layout) {
      return
    }
    get().update({
      layout: updateSplitRatio(layout, path, Math.min(0.85, Math.max(0.15, ratio)))
    })
  },
  toggleMaximize: (id) => {
    const snapshot = get().snapshot
    if (!snapshot.panes.some((pane) => pane.id === id)) {
      return
    }
    get().update({
      maximizedPane: snapshot.maximizedPane === id ? null : id,
      focusedPane: id
    })
  },
  placeChat: (reference, paneId) => {
    const snapshot = get().snapshot
    const existing = snapshot.panes.find((pane) =>
      sameChatSplitReference(pane.reference, reference)
    )
    if (paneId && existing && existing.id !== paneId) {
      return null
    }
    const id = paneId ?? existing?.id ?? snapshot.panes.find((pane) => !pane.reference)?.id
    if (paneId && !snapshot.panes.some((pane) => pane.id === paneId)) {
      return null
    }
    if (!id) {
      return get().addPane(snapshot.focusedPane, 'right', reference)
    }
    get().setPane(id, reference)
    return get().snapshot.panes.find((pane) => pane.id === id)?.reference === reference ? id : null
  }
}))

export function chatSplitAnchorId(id: string): string {
  return `cross-project-chat-split-${id}`
}
