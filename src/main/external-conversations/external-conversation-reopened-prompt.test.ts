import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { claudeProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { createTrackedJournalOpener } from '../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { createStructuredAgentSessionLogger } from '../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { StructuredAgentSessionStatusFeed } from '../native-chat/agent-session-wire/observations/structured-agent-session-status-feed'
import { StructuredAgentSessionTurnCompletionFeed } from '../native-chat/agent-session-wire/observations/structured-agent-session-turn-completion-feed'
import { indexedStatusFeedSession } from '../native-chat/agent-session-wire/observations/testing/structured-agent-session-status-feed-test-session.test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-link-index'
import { ExternalConversationSeam } from './external-conversation-seam'

const SESSION_ID = 'reopened-chat-1'
const FOLDER_ID = 'reopened-home-1'
const THREAD = { source: 'telegram' as const, externalId: '900001:dm' }
const journals = createTrackedJournalOpener()
let stateDirectory: string | undefined
let db: OrchestrationDb | undefined
let seam: ExternalConversationSeam | undefined

afterEach(async () => {
  seam?.dispose('connectors_disabled')
  db?.close()
  await journals.closeAll()
  if (stateDirectory) {
    await rm(stateDirectory, { recursive: true, force: true })
  }
})

async function journalWithOpenApproval() {
  stateDirectory = await mkdtemp(join(tmpdir(), 'orca-reopened-prompt-'))
  const journal = await journals.open({
    stateDirectory,
    now: () => 1_000,
    identity: {
      sessionId: SESSION_ID,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'claude',
      providerHandle: claudeProviderHandle('native-1', null)
    }
  })
  const at = (ordinal: number) => ({
    provider: 'claude' as const,
    sessionId: 'native-1',
    uuid: `item-${ordinal}`
  })
  const inThread = { fence: 0, turnScope: { kind: 'thread' as const } }
  await journal.appendItem(
    at(1),
    {
      kind: 'message',
      role: 'user',
      origin: 'connector',
      connectorConversation: THREAD,
      blocks: [{ type: 'text', text: 'tidy the folder' }]
    },
    inThread
  )
  await journal.appendItem(
    at(2),
    {
      kind: 'approval',
      toolName: 'Bash',
      displayName: 'Bash',
      title: 'Run command',
      detail: null,
      options: [
        { id: 'allow', label: 'Allow' },
        { id: 'deny', label: 'Deny' }
      ],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    },
    inThread
  )
  return journal
}

async function reopenedChat() {
  const journal = await journalWithOpenApproval()
  const sessions = new Map<string, ReturnType<typeof indexedStatusFeedSession<'claude'>>>()
  const statuses = new StructuredAgentSessionStatusFeed({
    logger: createStructuredAgentSessionLogger(),
    sessions,
    getConversation: () => null,
    now: Date.now
  })
  const turns = new StructuredAgentSessionTurnCompletionFeed({
    sessions,
    now: Date.now,
    readStatusState: async () => null,
    readChildWork: () => []
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat host implements only what the seam calls.
  const chat = {
    deps: { store: { getConversation: () => ({ currentFence: 0 }) } },
    publishedWork: statuses.readPublishedWork,
    readStatusSummary: statuses.readPublished,
    subscribeStatus: statuses.subscribe.bind(statuses),
    subscribeTurnCompletions: turns.subscribe.bind(turns)
  } as unknown as ConversationChat
  const link: ExternalConversationLink = {
    ...THREAD,
    sessionId: SESSION_ID,
    agent: 'claude',
    paneKey: chatPaneKey(SESSION_ID),
    bot: { kind: 'bot', botId: 'bot-1' },
    createdAt: 100
  }
  const folder = { id: FOLDER_ID, externalConversations: [link] }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [folder],
    getFolderWorkspace: (id) => (id === FOLDER_ID ? folder : undefined),
    updateFolderWorkspace: () => {}
  }
  const host: ExternalConversationHost = {
    chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} }
  }
  const orchestration = (db = new OrchestrationDb(':memory:'))
  const conversations = (seam = new ExternalConversationSeam({
    store,
    receipts: new DeliveryReceipts(() => orchestration),
    onWorkspaceRemoved: () => () => {},
    readHookRow: () => null,
    onAgentPaneChange: () => () => {},
    promptsAudience: () => true
  }))
  const connect = () => {
    const told: string[] = []
    conversations.watch(host, (event) => {
      if (event.kind === 'snapshot') {
        told.push(`snapshot ${event.conversations[0]?.prompt?.kind ?? 'none'}`)
      } else {
        told.push(event.kind === 'prompt' ? `prompt ${event.prompt.kind}` : event.kind)
      }
    })
    return told
  }

  // The app reopens the chat first, then reattaches the agent it kept.
  const publish = (phase?: 'starting' | 'ready', historical = false) => {
    const child = phase ? { generation: 'child-1', fence: 0, phase } : null
    sessions.set(SESSION_ID, indexedStatusFeedSession({ journal, child, provider: 'claude' }))
    return statuses.publish(SESSION_ID, journal, undefined, (projection) =>
      turns.observeProjection(SESSION_ID, projection, { historical })
    )
  }
  return { connect, publish }
}

it('shows a prompt left open before a restart once its reopened chat can take the answer', async () => {
  const { connect, publish } = await reopenedChat()
  const told = connect()
  await publish(undefined, true)
  await publish('starting')
  expect(told).toEqual(['snapshot none'])
  await publish('ready')
  await publish('ready')
  expect(told).toEqual(['snapshot none', 'prompt approval'])
})

it('still shows it to a connector that was watching when another one joins before the agent is ready', async () => {
  const { connect, publish } = await reopenedChat()
  const first = connect()
  await publish(undefined, true)
  await publish('starting')
  expect(connect()).toEqual(['snapshot approval'])
  await publish('ready')
  expect(first).toEqual(['snapshot none', 'prompt approval'])
})
