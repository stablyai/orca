import { z } from 'zod'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import { chatGridSize } from './chat-grid-fit'
import type { WorkspaceChatSplit, WorkspaceChatSplitPane } from './workspace-chat-split'

const layoutSchema = z.object({
  name: z.string().trim().min(1).max(64),
  order: z.array(z.int().nonnegative()),
  layout: z.enum(['horizontal', 'vertical', 'grid']),
  dividers: z
    .object({
      columns: z.array(z.number()).optional(),
      rows: z.array(z.number()).optional()
    })
    .optional()
})

export type ChatLayout = z.infer<typeof layoutSchema>

function identity(pane: WorkspaceChatSplitPane) {
  return workspaceIdentityOf(pane.owner, pane.worktreeId)
}

// Save positions in a stable workspace order. A new chat in the same workspace keeps its own tab.
export function chatLayoutKey(panes: readonly WorkspaceChatSplitPane[]): string {
  return `orca.chatLayouts.v1.${JSON.stringify(panes.map(identity).sort())}`
}

export function captureChatLayout(name: string, split: WorkspaceChatSplit): ChatLayout {
  const ids = split.panes.map(identity)
  const positions = new Map([...ids].sort().map((id, index) => [id, index]))
  return layoutSchema.parse({
    name,
    order: ids.map((id) => positions.get(id)),
    layout: split.layout,
    dividers: split.dividers
  })
}

function validEdges(edges: number[] | undefined, count: number) {
  if (!edges) {
    return true
  }
  return (
    count > 1 &&
    edges.length === count + 1 &&
    edges[0] === 0 &&
    edges[count] === 1 &&
    edges.every((edge, i) => i === 0 || edge - edges[i - 1]! >= 0.5 / count - 1e-10)
  )
}

export function readChatLayouts(raw: string | null, count: number): ChatLayout[] {
  if (!raw) {
    return []
  }
  let records: unknown
  try {
    records = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(records)) {
    return []
  }
  const layouts = new Map<string, ChatLayout>()
  for (const record of records) {
    const result = layoutSchema.safeParse(record)
    if (!result.success) {
      continue
    }
    const { name, layout, order, dividers } = result.data
    const { columns, rows } = chatGridSize(layout, count)
    if (
      order.length === count &&
      new Set(order).size === count &&
      order.every((i) => i < count) &&
      validEdges(dividers?.columns, columns) &&
      validEdges(dividers?.rows, rows)
    ) {
      layouts.set(name, result.data)
    }
  }
  return [...layouts.values()]
}

export function applyChatLayout(
  saved: ChatLayout,
  panes: readonly WorkspaceChatSplitPane[]
): WorkspaceChatSplit {
  const current = new Map(panes.map((pane) => [identity(pane), pane]))
  const ids = [...current.keys()].sort()
  return {
    layout: saved.layout,
    dividers: saved.dividers,
    panes: saved.order.map((i) => current.get(ids[i]!)!)
  }
}
