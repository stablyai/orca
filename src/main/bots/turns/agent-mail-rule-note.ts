// The agent mail rule for a chat without a bot's opening, which has it: once per context, or with each
// agent mail where Orca can't tell that the agent still has it.
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { orchestrationMailNotice } from '#shared/agent-session/journal/agent-session-message-source'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import { BoundedMap } from '#shared/collections/bounded-map'
import { AGENT_STATUS_RULE } from '#shared/orchestration/mailbox/agent-status-rule'

/** Only these tell Orca of every compaction; another agent may have lost the rule without a word. */
const REPORTS_COMPACTIONS: ReadonlySet<string> = new Set(['claude', 'codex'])

export function createAgentMailRuleNotes() {
  /** The context each chat has the rule in; null: not known to have it. */
  const had = new BoundedMap<string, { context: string | null }>({ maxEntries: 2_000 })
  // A new entry, so a send already on its way sees it too.
  const forget = (sessionId: string): void => void had.set(sessionId, { context: null })
  return {
    forget,
    note: (
      sessionId: string,
      message: AgentJournalMessageItem,
      { agent, context }: { agent: string | undefined; context: string }
    ): { text: string; given: () => void } | null => {
      const mail = orchestrationMailNotice(message.from)?.messages ?? []
      const planned = had.get(sessionId)
      const has =
        agent !== undefined && REPORTS_COMPACTIONS.has(agent) && planned?.context === context
      if (has || mail.every(({ from }) => from === BOT_ITEM_MAIL_SENDER)) {
        return null
      }
      return {
        text: `[Orca: agent mail. ${AGENT_STATUS_RULE}]`,
        given: () => {
          // Another send or a compaction since: whether the agent has it is unknown.
          if (had.get(sessionId) === planned) {
            had.set(sessionId, { context })
          } else {
            forget(sessionId)
          }
        }
      }
    }
  }
}
