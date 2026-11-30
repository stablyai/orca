import { z } from 'zod'
import { isStructuredTab } from '../../../../../shared/agent-session/view/structured-agent-session-tab'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'

export type ChatPaneDirection = 'horizontal' | 'vertical'

export type ChatTabPane =
  | { type: 'leaf'; tabId: string }
  | {
      type: 'split'
      id: string
      direction: ChatPaneDirection
      first: ChatTabPane
      second: ChatTabPane
      ratio: number
    }

const paneSchema: z.ZodType<ChatTabPane> = z.lazy(() =>
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('leaf'), tabId: z.string().min(1) }),
    z.object({
      type: z.literal('split'),
      id: z.string().min(1),
      direction: z.enum(['horizontal', 'vertical']),
      first: paneSchema,
      second: paneSchema,
      ratio: z.number().gt(0).lt(1)
    })
  ])
)

export const chatTabLayoutsSchema = z.record(z.string(), z.array(paneSchema))

export function shareChatTabGroup(first: Tab, second: Tab): boolean {
  return (
    first.worktreeId === second.worktreeId &&
    first.groupId === second.groupId &&
    (first.executionHostId ?? LOCAL_EXECUTION_HOST_ID) ===
      (second.executionHostId ?? LOCAL_EXECUTION_HOST_ID)
  )
}

export function chatTabPaneIds(pane: ChatTabPane): string[] {
  return pane.type === 'leaf'
    ? [pane.tabId]
    : [...chatTabPaneIds(pane.first), ...chatTabPaneIds(pane.second)]
}

export function pruneChatTabPane(
  pane: ChatTabPane,
  keep: (tabId: string) => boolean
): ChatTabPane | null {
  if (pane.type === 'leaf') {
    return keep(pane.tabId) ? pane : null
  }
  const first = pruneChatTabPane(pane.first, keep)
  const second = pruneChatTabPane(pane.second, keep)
  if (!first || !second) {
    return first ?? second
  }
  return first === pane.first && second === pane.second ? pane : { ...pane, first, second }
}

export function projectChatTabLayouts(layouts: readonly ChatTabPane[], tabs: readonly Tab[]) {
  const rootByTabId = new Map<string, string>()
  const panesByRoot = new Map<string, ChatTabPane>()
  if (layouts.length === 0) {
    return { rootByTabId, panesByRoot }
  }
  const chats = new Map(tabs.filter(isStructuredTab).map((tab) => [tab.id, tab]))
  for (const layout of layouts) {
    const ids = chatTabPaneIds(layout)
    const rootId = ids.find((id) => chats.has(id) && !rootByTabId.has(id))
    const root = rootId === undefined ? undefined : chats.get(rootId)
    if (!root) {
      continue
    }
    const used = new Set<string>()
    const visible = pruneChatTabPane(layout, (id) => {
      const tab = chats.get(id)
      if (!tab || !shareChatTabGroup(tab, root) || rootByTabId.has(id) || used.has(id)) {
        return false
      }
      used.add(id)
      return true
    })
    if (visible?.type === 'split') {
      panesByRoot.set(root.id, visible)
      for (const id of used) {
        rootByTabId.set(id, root.id)
      }
    }
  }
  return { rootByTabId, panesByRoot }
}

export function mapChatTabPane(
  node: ChatTabPane,
  transform: (pane: ChatTabPane) => ChatTabPane
): ChatTabPane {
  const replacement = transform(node)
  if (replacement !== node || node.type === 'leaf') {
    return replacement
  }
  const first = mapChatTabPane(node.first, transform)
  const second = mapChatTabPane(node.second, transform)
  return first === node.first && second === node.second ? node : { ...node, first, second }
}
