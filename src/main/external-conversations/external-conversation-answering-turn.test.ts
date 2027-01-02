import { afterEach, expect, it } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { createClaudeJournalTranslator } from '../claude/structured/journal/claude-structured-journal-translation'
import { JournalSqlScope } from '../native-chat/agent-session-journal/chat-reads/journal-sql-scope'
import { JournalSqlStatusContext } from '../native-chat/agent-session-journal/status/journal-sql-status-context'
import {
  readJournalSqlCurrentWork,
  readJournalSqlWorkState
} from '../native-chat/agent-session-journal/current-work/journal-sql-work-read'
import type Database from '../sqlite/sync-database'
import {
  CLAUDE_SESSION,
  FOLDER_ID,
  NOW,
  THREAD,
  assistantTextFrame,
  bgBashFrame,
  createFollowupJournalDb,
  localOpenerBody,
  resultFrame,
  slackOpenerBody,
  taskNotificationFrame,
  taskStartedFrame
} from './claude-background-task-followup-journal.test-fixture'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ExternalConversationHost } from './external-conversation-host'
import { ExternalConversationSeam } from './external-conversation-seam'
import { quietSeamDeps } from './external-conversation-seam-deps.test-fixture'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

function liveWork(db: Database, sessionId: string) {
  const authority = {
    handle: sessionId,
    record: {
      currentFence: 1,
      ownerObservation: { claimStatus: 'live' as const, handoffStage: null, unreconciled: false }
    },
    child: { fence: 1 },
    handingOver: [],
    continuingUnadmitted: [],
    finalizing: [],
    openedThrough: { epoch: 'e1', sequence: 0 },
    operationalRevision: 1
  }
  const context = new JournalSqlStatusContext(new JournalSqlScope(db, sessionId, 'e1'), 'state')
  return readJournalSqlWorkState(context, readJournalSqlCurrentWork(context, authority), authority)
}

async function linkedClaudeChat() {
  const sessionId = testOrcaSessionId('00000901')
  const paneKey = chatPaneKey(sessionId)
  const journal = createFollowupJournalDb(sessionId)
  const link: ExternalConversationLink = {
    ...THREAD,
    sessionId,
    agent: 'claude',
    paneKey,
    bot: { kind: 'bot', botId: 'agent-example' },
    createdAt: NOW - 10_000
  }
  const folder = { id: FOLDER_ID, externalConversations: [link] }
  const row: AgentStatusIpcPayload = {
    paneKey,
    state: 'working',
    prompt: '',
    connectionId: null,
    receivedAt: NOW,
    stateStartedAt: NOW,
    structuredHost: 'owned'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the seam reads only these chat methods here
  const chat = {
    publishedWork: () => liveWork(journal.db, sessionId),
    subscribeTurnCompletions: () => () => {},
    observeJournalPublications: () => () => {},
    journalReads: async () => journal.reads
  } as unknown as ConversationChat
  const host: ExternalConversationHost = {
    chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} }
  }
  const seam = new ExternalConversationSeam(
    quietSeamDeps({
      store: {
        getWorktreeMeta: () => undefined,
        setWorktreeMeta: () => {},
        getRepos: () => [],
        getAllWorktreeMeta: () => ({}),
        getFolderWorkspaces: () => [folder],
        getFolderWorkspace: () => folder,
        updateFolderWorkspace: () => {}
      },
      receipts: new DeliveryReceipts(() => journal.orchDb),
      readHookRow: () => row,
      actsForOf: () => 'owner',
      promptsAudience: () => true
    })
  )
  const release = seam.watch(host, () => {})
  const snapshot = await journal.reads.claudeSnapshot()
  const translator = createClaudeJournalTranslator({
    sink: {
      appendItem: journal.writeItem,
      appendTombstone: () => {},
      publish: () => {},
      journalSnapshot: () => snapshot
    }
  })
  cleanups.push(() => {
    translator.dispose()
    release()
    seam.dispose('connectors_disabled')
    journal.close()
  })
  const frame = async (at: number, message: Record<string, unknown>, extra?: object) => {
    translator.handle({
      type: 'message',
      sessionId,
      observedAt: at,
      message: { session_id: CLAUDE_SESSION, parent_tool_use_id: null, ...message },
      ...extra
    })
    await journal.flushWrites()
  }
  const ask = async (id: string, body: ReturnType<typeof localOpenerBody>, at: number) => {
    journal.admitUserMessage(id, body, at)
    await journal.acceptUserDispatch(id, `u-${id}`, at + 1)
    await frame(
      at + 2,
      {
        type: 'user',
        uuid: `u-${id}`,
        message: { role: 'user', content: [{ type: 'text', text: 'ask' }] }
      },
      {
        startsTurn: true,
        clientMessageId: id,
        startedSend: { clientMessageId: id, requestedAt: at }
      }
    )
  }
  return { ask, frame, target: () => seam.replyTarget(paneKey) }
}

it('claims a request only for the turn it opened, not for the background turn that follows', async () => {
  const chat = await linkedClaudeChat()
  await chat.ask('request', slackOpenerBody('del-1', 'Run the tests'), NOW)
  expect(chat.target()).toMatchObject({ answerDeliveryId: 'del-1', provenRequest: 'del-1' })

  await chat.frame(NOW + 20, bgBashFrame('a-bg', 'toolu_1'))
  await chat.frame(NOW + 22, taskStartedFrame('bg_1', 'toolu_1'))
  await chat.frame(NOW + 50, resultFrame('r-1', 'Running in background.'))
  await chat.frame(NOW + 1_000, taskNotificationFrame('wake-1', 'bg_1', 'toolu_1'))
  await chat.frame(NOW + 1_100, assistantTextFrame('a-wake', 'Tests finished.'))
  // The newest request still reads as the opener here, which is why the turn's own record decides.
  expect(chat.target()?.answerDeliveryId).toBe('del-1')
  expect(chat.target()?.provenRequest).toBeUndefined()

  await chat.frame(NOW + 1_200, resultFrame('r-2', 'Tests finished.'))
  await chat.ask('desktop', localOpenerBody('Asked in Orca'), NOW + 2_000)
  expect(chat.target()).not.toBeNull()
  expect(chat.target()?.provenRequest).toBeUndefined()
})
