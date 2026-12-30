import { agentJournalItemKey } from '../journal/agent-session-journal-item-key'
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** This Orca sends chats to another computer and takes them in. */
export const CHAT_MOVE_RUNTIME_CAPABILITY = 'chat.move.v1' as const

/** Where a chat went. `locked`: the other computer has not said yet whether it arrived. */
export const AgentSessionMovedToSchema = lazyZodSchema(() =>
  z.object({
    state: z.enum(['locked', 'moved']),
    label: z.string().min(1),
    workspaceId: z.string().min(1),
    installationId: z.string().min(1),
    sessionId: z.string().min(1)
  })
)
export type AgentSessionMovedTo = Readonly<z.infer<typeof AgentSessionMovedToSchema>>

/** A boundary row the host writes when a chat arrives: "Moved from <computer>". */
export const AGENT_SESSION_MOVED_FROM_PRESENTATION = 'moved-from'
export const AGENT_SESSION_MOVED_FROM_LEAD = 'Moved from'

const MOVE_CATCH_UP_ROW = agentJournalItemKey({
  provider: 'orca',
  clientMessageId: 'history-catch-up:rewind-move-'
})

/** "Claude got the earlier conversation as context.": a moved chat's "Moved from" already says so.
 *  The warning that it was skipped is another row and still shows. */
export const isMoveCatchUpRow = (itemId: string | undefined): boolean =>
  itemId?.startsWith(MOVE_CATCH_UP_ROW) === true
