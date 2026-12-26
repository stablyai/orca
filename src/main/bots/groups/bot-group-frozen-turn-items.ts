import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'

// Frozen group turns are validated by older clients' BotGroupMessageSchema; strip display-only context usage.
export function frozenBotGroupTurnItems(items: AgentJournalRenderItem[]): AgentJournalRenderItem[] {
  let sanitized: AgentJournalRenderItem[] | null = null
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (item.body.kind === 'turn' && item.body.contextUsage !== undefined) {
      if (!sanitized) {
        sanitized = items.slice(0, i)
      }
      const { contextUsage: _contextUsage, ...body } = item.body
      sanitized.push({ ...item, body })
    } else if (sanitized) {
      sanitized.push(item)
    }
  }
  return sanitized ?? items
}
