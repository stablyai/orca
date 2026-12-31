import type { ChatMoveRequest, MovePlan } from '#shared/rpc-contract/workspace-chat-migration'

export function planMoves(plan: MovePlan, selection: ChatMoveRequest['selection']) {
  const rows = plan.chats.filter(
    (chat) =>
      selection.kind === 'all' ||
      (selection.kind === 'chat' ? chat.id === selection.id : chat.workspace === selection.id)
  )
  if (!rows.length) {
    throw new Error('No eligible chats found for that selection.')
  }
  const pairs =
    selection.kind === 'all'
      ? selection.mapping
      : [{ from: rows[0].workspace, to: selection.target }]
  const mapping = new Map(pairs.map(({ from, to }) => [from, to]))
  const groups = new Set(rows.map((row) => row.workspace))
  if (
    mapping.size !== pairs.length ||
    new Set(mapping.values()).size !== pairs.length ||
    mapping.size !== groups.size ||
    pairs.some((pair) => !groups.has(pair.from))
  ) {
    throw new Error('Map each source workspace to a distinct destination exactly once.')
  }
  const sources = new Map(plan.workspaces.map((w) => [w.key, w]))
  const targets = new Map(plan.destinations.map((w) => [w.key, w]))
  return rows.map((row) => {
    const source = sources.get(row.workspace)
    const target = targets.get(mapping.get(row.workspace) ?? '')
    if (!source || !target || source.kind !== target.kind) {
      throw new Error('Select an existing destination of the same workspace type for every source.')
    }
    return { row, source, target }
  })
}
