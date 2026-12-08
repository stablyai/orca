import { describe, expect, it } from 'vitest'
import type { AgentJournalToolAddedItem } from '../../../../shared/agent-journal-orca-card-items'
import { AgentJournalItemBodySchema } from '../../../../shared/agent-session/journal/agent-session-journal-schemas'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { storedItem, storedItemBody } from './journal-storage-schema'
import { storageVerdict, strictStorage } from './journal-storage-strict'

function toolAddedItem(icon?: string): AgentJournalRenderItem {
  const body: AgentJournalToolAddedItem = {
    kind: 'tool-added',
    botId: 'bot-1',
    tool: {
      name: 'custom-cal',
      detail: 'https://mcp.example.com/cal',
      remote: true,
      ...(icon !== undefined ? { icon } : {})
    },
    addedAt: 1700000000000
  }
  return {
    itemId: 'item-tool-added',
    revision: 1,
    body,
    sequence: 1,
    observedAt: 1700000000000
  }
}

describe('journal storage schema for tool-added items', () => {
  it('accepts tool-added items with and without optional icon', () => {
    const strictItem = strictStorage(storedItem)
    const strictBody = strictStorage(storedItemBody)

    for (const icon of [undefined, 'calendar', 'https://cdn.example.com/icon.png']) {
      const item = toolAddedItem(icon)
      expect(AgentJournalItemBodySchema.parse(item.body)).toEqual(item.body)
      expect(storedItem.parse(item)).toEqual(item)
      expect(storageVerdict(strictItem, item)).toBe('stored')
      expect(storageVerdict(strictBody, item.body)).toBe('stored')
    }
  })

  it('rejects empty icon strings as damaged storage', () => {
    const strictItem = strictStorage(storedItem)
    const item = toolAddedItem('')
    expect(storedItem.safeParse(item).success).toBe(false)
    expect(storageVerdict(strictItem, item)).toBe('damage')
  })
})
