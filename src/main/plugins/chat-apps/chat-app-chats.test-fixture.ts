import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { applyJournalDomainSubmission } from '../../native-chat/agent-session-journal/journal-domain-submission-admission'
import type Database from '../../sqlite/sync-database'

/** The chat takes a message as it does in Orca. */
export function saveInTestChat(
  chats: InstanceType<typeof Database>,
  { folder, workspaceId }: { folder: string; workspaceId: string },
  sessionId: string,
  messageId: string,
  body: AgentJournalMessageItem
): void {
  chats
    .prepare(
      "INSERT OR IGNORE INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence) VALUES(?,?,'e1',1,1)"
    )
    .run(workspaceId, sessionId)
  chats.exec('BEGIN IMMEDIATE')
  applyJournalDomainSubmission(
    chats,
    folder,
    { sessionId, epoch: 'e1' },
    {
      kind: 'submission',
      input: {
        clientMessageId: messageId,
        body,
        payloadFingerprint: messageId,
        fence: 1,
        handoverRecorded: true,
        origin: 'client',
        source: { kind: 'user' }
      }
    },
    {
      identity: {
        sessionId,
        workspaceId,
        hostId: LOCAL_EXECUTION_HOST_ID,
        agent: 'claude',
        providerHandle: null
      }
    },
    Date.now()
  )
  chats.exec('COMMIT')
}
