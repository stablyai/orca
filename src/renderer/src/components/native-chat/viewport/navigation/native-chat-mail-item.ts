import { orchestrationMailNotice } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'

/** The loaded chat item that delivered one orchestration message; one item can carry several. */
export function nativeChatMailItemId(
  items: readonly AgentJournalRenderItem[] | undefined,
  mailId: string
): string | null {
  const item = items?.findLast(
    ({ body }) =>
      body.kind === 'message' &&
      orchestrationMailNotice(body.from)?.messages.some((mail) => mail.messageId === mailId)
  )
  return item?.itemId ?? null
}
