import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import type { DiscardableReplyJournal } from '../../local-connectors/disconnect-replies'
import type { ExternalConversationLinkStore } from '../../external-conversations/external-conversation-links'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import {
  hasJournalConnectorDelivery,
  readJournalConnectorReplies,
  type JournalConnectorDeliveryCheck
} from '../../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import {
  fillJournalConnectorReplies,
  sentJournalConnectorReplies
} from '../../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { applyJournalDomainSubmission } from '../../native-chat/agent-session-journal/journal-domain-submission-admission'
import type { ConversationChat } from '../../external-conversations/external-conversation-chat'
import type { ExternalConversationHost } from '../../external-conversations/external-conversation-host'
import type { AgentSessionAwaitedQuestion } from '#shared/agent-session/agent-session-wire'
import type { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type Database from '../../sqlite/sync-database'

/** What a chat was handed. */
export type TestChatMessage = {
  session: string
  text: string
  body: AgentJournalMessageItem
  delivery: { account: string; deliveryId: string }
}

/** The chat takes a message as it does in Orca. */
function saveInTestChat(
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

/** The chats of a pretend Orca, and what opens them for an assistant. */
export function testChats({
  database,
  folder,
  workspaceId,
  taken,
  asking,
  onSend
}: {
  database: InstanceType<typeof Database>
  folder: string
  workspaceId: ReturnType<typeof folderWorkspaceKey>
  taken: TestChatMessage[]
  asking: Record<string, AgentSessionAwaitedQuestion>
  onSend: (save: () => void) => Promise<void> | void
}) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what a delivery uses.
  const chat = {
    deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
    send: async (
      _caller: unknown,
      {
        envelope,
        body
      }: {
        envelope: { sessionId: string; clientOperationId: string }
        body: AgentJournalMessageItem
      }
    ) => {
      await onSend(() => {
        saveInTestChat(
          database,
          { folder, workspaceId },
          envelope.sessionId,
          envelope.clientOperationId,
          body
        )
        taken.push({
          session: envelope.sessionId,
          text: JSON.stringify(body.blocks),
          body,
          delivery: body.connectorDelivery!
        })
      })
      return { ok: true, value: { ...envelope, submission: { dispatchState: 'accepted' } } }
    },
    subscribeTurnCompletions: () => () => {},
    publishedWork: (sessionId: string) => {
      const asksIn = asking[sessionId] && taken.find(({ session }) => session === sessionId)
      const asyncQuestionOpener = { itemId: 'opener', body: asksIn?.body }
      return asksIn ? { actionablePrompts: [], asyncQuestionOpener } : null
    },
    readStatusSummary: (sessionId: string) => ({ awaitsQuestion: asking[sessionId] }),
    currentWork: async () => null,
    conversation: async () => ({ journal: { queuedMessages: { returned: async () => [] } } })
  } as unknown as ConversationChat
  let sessions = 0
  const conversations: ExternalConversationHost = {
    chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
    bots: {
      refusal: () => null,
      open: async () => ({
        worktreeId: workspaceId,
        sessionId: `chat-${taken.length}-${++sessions}`,
        agent: 'claude'
      }),
      workLinks: async () => []
    }
  }
  return { chat, conversations }
}

/** The assistant answered everything, and the chat apps took it. */
export function answerAllInTestChat(chats: InstanceType<typeof Database>): void {
  const rows = readJournalConnectorReplies(chats)
  const fills = rows.map(({ account, deliveryId }) => ({
    account,
    deliveryId,
    outcome: 'answered' as const,
    answerDeliveryId: deliveryId,
    prose: 'Done.'
  }))
  fillJournalConnectorReplies(chats, fills, Date.now())
  sentJournalConnectorReplies(chats, rows, Date.now())
}

type Store = ExternalConversationLinkStore
export type TestFolder = ReturnType<NonNullable<Store['getFolderWorkspaces']>>[number]

/** The one folder that an assistant works in. */
export const testFolders = (read: () => TestFolder, write: (next: TestFolder) => void): Store => ({
  getWorktreeMeta: () => undefined,
  setWorktreeMeta: () => {},
  getRepos: () => [],
  getAllWorktreeMeta: () => ({}),
  getFolderWorkspaces: () => [read()],
  getFolderWorkspace: read,
  updateFolderWorkspace: (_id, patch) => write({ ...read(), ...patch })
})

/** What Orca still has to send. */
export const testReplies = (
  chats: InstanceType<typeof Database>,
  read: () => JournalConnectorReplyRow[],
  write: (next: JournalConnectorReplyRow[]) => void
): DiscardableReplyJournal =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what the inbox reads.
  ({
    readOwed: async () => read(),
    sent: async () => write([]),
    discardAccount: async (account: string) => {
      write(read().filter((row) => row.account !== account))
      return true
    },
    delivered: async (delivery: JournalConnectorDeliveryCheck) =>
      hasJournalConnectorDelivery(chats, delivery)
  }) as unknown as DiscardableReplyJournal

/** The answer of a chat to a message that it was handed. */
export const testAnswer = (
  { session, delivery: { account, deliveryId } }: TestChatMessage,
  externalId: string,
  messageId: string,
  prose: string
): JournalConnectorReplyRow => ({
  account,
  deliveryId,
  conversation: { source: 'plugin', externalId },
  sessionId: session,
  epoch: 'epoch',
  messageId,
  queued: false,
  fill: { outcome: 'answered', answerDeliveryId: deliveryId, prose, filledAt: Date.now() }
})

/** Somebody mentions the assistant in a group. */
export const groupMessage = (id: string, more: Partial<ChatIncoming>): ChatIncoming => ({
  id,
  chat: { id: 'room:1', kind: 'group', name: 'Launch' },
  sender: { id: 'maya', name: 'Maya' },
  text: 'what broke?',
  addressed: 'me',
  forwarded: [],
  ...more
})
