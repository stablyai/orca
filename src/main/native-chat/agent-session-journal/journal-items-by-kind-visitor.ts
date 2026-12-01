import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'

export async function visitItemsByKindPages(
  filter: {
    kinds: readonly AgentJournalRenderItem['body']['kind'][]
    running?: boolean
    agentId?: string
    outputs?: 'preview'
    signal?: AbortSignal
  },
  visit: (
    itemId: string,
    sequence: number,
    body: AgentJournalRenderItem['body'],
    entry: AgentJournalRenderItem,
    raw: AgentJournalRenderItem
  ) => void,
  readPage: (
    afterOrdinal: number
  ) => Promise<{ items: AgentJournalRenderItem[]; nextOrdinal: number | null }>
): Promise<void> {
  let afterOrdinal = -1
  for (;;) {
    filter.signal?.throwIfAborted()
    const page = await readPage(afterOrdinal)
    for (const entry of page.items) {
      visit(entry.itemId, entry.sequence, entry.body, entry, entry)
    }
    if (page.nextOrdinal === null) {
      return
    }
    afterOrdinal = page.nextOrdinal
  }
}
