import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { indexBotGroupTurnStretches } from '../../shared/bots/bot-group-journal'

// Frozen group turns are validated by older clients' BotGroupMessageSchema; strip display-only context usage.
export function indexFrozenBotGroupJournal(
  snapshot: Parameters<typeof indexBotGroupTurnStretches>[0],
  takesOver?: Parameters<typeof indexBotGroupTurnStretches>[1]
): ReturnType<typeof indexBotGroupTurnStretches> {
  let sanitized: AgentJournalRenderItem[] | null = null
  for (let i = 0; i < snapshot.items.length; i++) {
    const item = snapshot.items[i]
    if (item.body.kind === 'turn' && item.body.contextUsage !== undefined) {
      if (!sanitized) {
        sanitized = snapshot.items.slice(0, i)
      }
      const { contextUsage: _contextUsage, ...body } = item.body
      sanitized.push({ ...item, body })
    } else if (sanitized) {
      sanitized.push(item)
    }
  }
  return indexBotGroupTurnStretches(
    sanitized ? { ...snapshot, items: sanitized } : snapshot,
    takesOver
  )
}
