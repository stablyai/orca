import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { agentJournalTurnBody } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { claudeProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { createTrackedJournalOpener } from '../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { createStructuredAgentSessionLogger } from '../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { StructuredAgentSessionClientDelivery } from '../native-chat/agent-session-wire/publication/subscribers/structured-agent-session-client-delivery'
import { indexedStatusFeedSession } from '../native-chat/agent-session-wire/observations/testing/structured-agent-session-status-feed-test-session.test-fixture'
import { toConnectorEvent } from '../connector-cloud/connector-event-wire'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ConversationEvent } from './external-conversation-events'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-link-index'
import type { EndedTurnReplies } from './external-conversation-reply-fill'
import { ExternalConversationSeam } from './external-conversation-seam'
import { asLocalBridge } from './external-conversation-watch-audiences'

const SESSION_ID = 'reopened-chat-1'
const FOLDER_ID = 'reopened-home-1'
const THREAD = { source: 'telegram' as const, externalId: '900001:dm' }
const SLACK_DM = { source: 'slack' as const, externalId: 'T01:D01:D01:U01' }
type Conversation = typeof THREAD | typeof SLACK_DM
const ANSWER = 'The folder is tidy: https://github.com/example/garden/pull/7'
const journals = createTrackedJournalOpener()
let stateDirectory: string | undefined
let db: OrchestrationDb | undefined
let seam: ExternalConversationSeam | undefined

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }))

afterEach(async () => {
  vi.useRealTimers()
  seam?.dispose('connectors_disabled')
  db?.close()
  await journals.closeAll()
  if (stateDirectory) {
    await rm(stateDirectory, { recursive: true, force: true })
  }
})

async function journalWithOpenApproval(
  conversation: Conversation,
  { typedInOrca, askedLater }: { typedInOrca: boolean; askedLater: boolean }
) {
  stateDirectory = await mkdtemp(join(tmpdir(), 'orca-reopened-prompt-'))
  const journal = await journals.open({
    stateDirectory,
    now: Date.now,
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
  const opener = await journal.appendItem(
    at(1),
    {
      kind: 'message',
      role: 'user',
      ...(typedInOrca
        ? {}
        : {
            origin: 'connector' as const,
            connectorConversation: conversation,
            connectorDelivery: { account: 'account-1', conversation, deliveryId: 'delivery-1' }
          }),
      blocks: [{ type: 'text', text: 'tidy the folder' }]
    },
    inThread
  )
  const turnKey = {
    provider: 'legacy' as const,
    agent: 'claude' as const,
    sessionId: 'native-1',
    recordId: 'turn:1'
  }
  const writeTurn = (over: boolean) =>
    journal.appendItem(
      turnKey,
      agentJournalTurnBody({
        turnId: 'turn-1',
        userItemId: opener.itemId,
        startedAt: Date.now(),
        ...(over
          ? { state: 'completed', outcome: 'success', completedAt: Date.now() }
          : { state: 'running' })
      }),
      inThread
    )
  const turnRow = await writeTurn(false)
  const ask = () =>
    journal.appendItem(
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
  let asked = askedLater ? null : await ask()
  const endTurn = async () => {
    await journal.appendItem(
      at(3),
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: ANSWER }] },
      { fence: 0, turnScope: { kind: 'turn', turnItemId: turnRow.itemId } }
    )
    await writeTurn(true)
  }
  const answerInOrca = () =>
    journal.mutatePrompt({
      itemId: asked!.itemId,
      expectedRevision: asked!.revision,
      kind: 'approval',
      resolution: {
        state: 'resolved',
        selectedOptionId: 'allow',
        resolvedBy: 'client-1',
        resolvedAt: Date.now()
      },
      options: { fence: 0, turnScope: { kind: 'thread' } }
    })
  const askNow = async () => void (asked = await ask())
  return { journal, promptId: asked?.itemId ?? '', askNow, answerInOrca, endTurn }
}

/** A chat whose agent asked, then Orca restarted: it is opened first, its kept agent comes back after. */
async function reopenedChat({
  conversation = THREAD,
  bot = { kind: 'bot', botId: 'bot-1' },
  typedInOrca = false,
  askedLater = false,
  outbox = true
}: {
  conversation?: Conversation
  bot?: ExternalConversationLink['bot']
  typedInOrca?: boolean
  askedLater?: boolean
  outbox?: boolean
} = {}) {
  const { journal, promptId, askNow, answerInOrca, endTurn } = await journalWithOpenApproval(
    conversation,
    { typedInOrca, askedLater }
  )
  type Sessions = ConstructorParameters<typeof StructuredAgentSessionClientDelivery>[0]
  const sessions: Sessions = new Map()
  const published: unknown = {
    logger: createStructuredAgentSessionLogger(),
    adapter: {},
    store: {
      getRecord: () => null,
      getConversation: () => null,
      replacedRuntime: () => undefined,
      isSessionTabRetired: () => false,
      updateRecord: async () => null
    }
  }
  type Deps = ReturnType<ConstructorParameters<typeof StructuredAgentSessionClientDelivery>[2]>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: publishing a chat reads only these.
  const deps = published as Deps
  const delivery = new StructuredAgentSessionClientDelivery(
    sessions,
    Date.now,
    () => deps,
    { onJournalActivity: () => {} },
    () => {},
    () => {},
    () => null
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat host implements only what the seam calls.
  const chat = {
    deps: { store: { getConversation: () => ({ currentFence: 0 }) } },
    publishedWork: delivery.readPublishedWork,
    currentWork: delivery.readCurrentWork,
    journalReads: async () => journal.reads,
    readStatusSummary: delivery.readStatusSummary,
    willAskAgain: delivery.turnCompletionFeed.reopened.willAsk,
    subscribeTurnCompletions: delivery.subscribeTurnCompletions,
    respondToPrompt: async () => ({ ok: false, refusal: { code: 'agent_session_not_attached' } })
  } as unknown as ConversationChat
  const paneKey = chatPaneKey(SESSION_ID)
  const link: ExternalConversationLink = {
    ...conversation,
    sessionId: SESSION_ID,
    agent: 'claude',
    paneKey,
    bot,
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
    chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a linked bot chat reads only these.
    bots: {
      refusal: () => null,
      workLinks: async () => []
    } as unknown as ExternalConversationHost['bots']
  }
  const orchestration = (db = new OrchestrationDb(':memory:'))
  const paneListeners = new Set<
    Parameters<ConstructorParameters<typeof ExternalConversationSeam>[0]['onAgentPaneChange']>[0]
  >()
  let row: AgentStatusIpcPayload | null = null
  const filled: EndedTurnReplies[] = []
  const conversations = (seam = new ExternalConversationSeam({
    store,
    receipts: new DeliveryReceipts(() => orchestration),
    onWorkspaceRemoved: () => () => {},
    readHookRow: () => row,
    onAgentPaneChange: (listener) => {
      paneListeners.add(listener)
      return () => paneListeners.delete(listener)
    },
    promptsAudience: () => true,
    replyFill: () =>
      outbox
        ? async (turn) => {
            filled.push(turn)
            return { covered: new Set([conversation.externalId]), paused: false }
          }
        : null
  }))
  const sent: ConversationEvent[] = []
  const connect = (localBridge = false) => {
    const told: string[] = []
    conversations.watch(localBridge ? asLocalBridge(host) : host, (event) => {
      if (event.kind !== 'snapshot') {
        sent.push(event)
      }
      if (event.kind === 'snapshot') {
        told.push(`snapshot ${event.conversations[0]?.prompt?.kind ?? 'none'}`)
      } else if (event.kind === 'prompt') {
        told.push(`prompt ${event.answered ? 'answered' : event.prompt.kind}`)
      } else {
        told.push('adopted' in event && event.adopted ? `${event.kind} in Orca` : event.kind)
      }
    })
    return told
  }
  /** The attention news every prompt-aware reader in Orca hears: its notifications. */
  const notified: string[] = []
  delivery.subscribeTurnCompletions({
    id: 'notifications',
    includePrompts: true,
    emit: (event) => void notified.push(event.type)
  })
  const setPhase = (phase?: 'starting' | 'ready' | null) => {
    const child = phase ? { generation: 'child-1', fence: 0, phase } : null
    const session: unknown = indexedStatusFeedSession({ journal, child, provider: 'claude' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: publishing reads only the fixture's fields.
    sessions.set(SESSION_ID, session as Parameters<Sessions['set']>[1])
  }
  // Reads run off this thread; one asked after a publication is answered after it.
  const settle = async () => {
    await delivery.readStopping(SESSION_ID)
    await new Promise(setImmediate)
  }
  return {
    connect,
    sent,
    filled,
    notified,
    promptId,
    askNow,
    answerInOrca,
    endTurn,
    seam: conversations,
    delivery,
    host,
    open: async () => {
      setPhase()
      delivery.publishRestored(SESSION_ID)
      await settle()
    },
    agent: async (phase: 'starting' | 'ready' | null) => {
      setPhase(phase)
      delivery.publishStatus(SESSION_ID)
      await settle()
    },
    unrelatedChange: async () => {
      Object.assign(sessions.get(SESSION_ID)!, { restartResume: { phase: 'resuming' } })
      delivery.publishStatus(SESSION_ID)
      delivery.reobserveTurnEnd(SESSION_ID)
      await settle()
    },
    committed: async () => {
      delivery.reobserveTurnEnd(SESSION_ID)
      await settle()
    },
    pane: (state: 'working' | 'waiting' | 'done') => {
      row = {
        paneKey,
        state,
        prompt: '',
        connectionId: null,
        receivedAt: Date.now(),
        stateStartedAt: Date.now(),
        structuredHost: 'owned'
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the seam reads only paneKey.
      paneListeners.forEach((listener) => listener({ paneKey } as Parameters<typeof listener>[0]))
    }
  }
}

const HOLD_MS = 1_000

it('asks an open question again once its agent is back, also when it was just raised, and only once', async () => {
  const chat = await reopenedChat()
  const told = chat.connect(true)
  await chat.open()
  await chat.agent('starting')
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  expect(told).toEqual(['snapshot none'])
  await chat.agent('ready')
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  expect(told).toEqual(['snapshot none', 'turn-started', 'prompt approval'])
  await chat.unrelatedChange()
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  expect(told).toEqual(['snapshot none', 'turn-started', 'prompt approval'])
  expect(chat.notified).toEqual([])
})

it('asks a question raised a moment before a fast restart', async () => {
  const chat = await reopenedChat()
  const told = chat.connect(true)
  await chat.open()
  await chat.agent('ready')
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  expect(told).toEqual(['snapshot none', 'turn-started', 'prompt approval'])
})

it('asks the other chat app though an answer was refused while the agent started', async () => {
  const chat = await reopenedChat()
  const first = chat.connect()
  await chat.open()
  await chat.agent('starting')
  expect(chat.connect()).toEqual(['snapshot approval'])
  expect(await chat.seam.answer(chat.host, THREAD, chat.promptId, 'allow')).toMatchObject({
    outcome: 'refused'
  })
  await chat.agent('ready')
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  expect(first).toEqual(['snapshot none', 'prompt approval'])
})

it('tells a chat app that joins during the start only once the question can be answered', async () => {
  const chat = await reopenedChat()
  await chat.open()
  await chat.agent('starting')
  const told = chat.connect(true)
  expect(told).toEqual(['snapshot approval'])
  await chat.agent('ready')
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  expect(told).toEqual(['snapshot approval', 'prompt approval'])
})

it('never asks a question that was closed while the agent started', async () => {
  const chat = await reopenedChat()
  await chat.open()
  await chat.agent('starting')
  const told = chat.connect(true)
  await chat.answerInOrca()
  await chat.committed()
  await chat.agent('ready')
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  expect(told).not.toContain('prompt approval')
})

it('does not ask again on a later status change when the agent was back before the chat app', async () => {
  const chat = await reopenedChat()
  await chat.open()
  await chat.agent('ready')
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  const told = chat.connect()
  await chat.unrelatedChange()
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  expect(told).toEqual(['snapshot approval'])
})

it("sends the answer of a chat's own request to it after a restart, with its words", async () => {
  const chat = await reopenedChat()
  chat.pane('waiting')
  await chat.open()
  await chat.agent('ready')
  const told = chat.connect(true)
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  await chat.answerInOrca()
  await chat.committed()
  chat.pane('working')
  await chat.endTurn()
  chat.pane('done')
  await chat.committed()
  vi.useRealTimers()
  await vi.waitFor(() => expect(told.some((event) => event.startsWith('turn-ended'))).toBe(true))
  expect(chat.filled).toMatchObject([{ stamps: [{ deliveryId: 'delivery-1' }], prose: ANSWER }])
  expect(told.filter((event) => event.endsWith('in Orca'))).toEqual([])
})

it.each([
  ['a thread', { kind: 'bot', botId: 'bot-1' }],
  ['the Home chat', { kind: 'bot-chat', botId: 'bot-1' }]
] as const)(
  'tells %s its own turn ended after a restart, though no working status came first',
  async (_, bot) => {
    const chat = await reopenedChat({ conversation: SLACK_DM, bot })
    chat.connect()
    chat.pane('waiting')
    await chat.open()
    await chat.agent('ready')
    await vi.advanceTimersByTimeAsync(HOLD_MS)
    await chat.answerInOrca()
    await chat.committed()
    await chat.endTurn()
    chat.pane('done')
    await chat.committed()
    vi.useRealTimers()
    await vi.waitFor(() => expect(chat.sent.at(-1)?.kind).toBe('turn-ended'))
    expect(chat.filled).toMatchObject([{ stamps: [{ deliveryId: 'delivery-1' }], prose: ANSWER }])
    const wire = chat.sent.map((event) => toConnectorEvent(event, new Set()))
    expect(wire.at(-1)).toMatchObject({ kind: 'turn-ended', turnId: expect.any(Number) })
  }
)

it('keeps the words of a turn typed in Orca from the Home chat after a restart', async () => {
  const chat = await reopenedChat({
    conversation: SLACK_DM,
    bot: { kind: 'bot-chat', botId: 'bot-1' },
    typedInOrca: true
  })
  chat.connect()
  chat.pane('waiting')
  await chat.open()
  await chat.agent('ready')
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  await chat.answerInOrca()
  await chat.committed()
  chat.pane('working')
  await chat.endTurn()
  chat.pane('done')
  await chat.committed()
  vi.useRealTimers()
  await vi.waitFor(() => expect(chat.sent.at(-1)?.kind).toBe('turn-ended'))
  expect(chat.filled).toEqual([])
  expect(chat.sent.at(-1)).toMatchObject({ adopted: true })
  expect(chat.sent.at(-1)).not.toHaveProperty('lastAssistantMessage')
})

it('waits for the next agent when the chat closes and reopens before the question is asked', async () => {
  const chat = await reopenedChat()
  const told = chat.connect(true)
  await chat.open()
  await chat.agent('ready')
  chat.delivery.closeSession(SESSION_ID, { listed: true })
  await chat.open()
  await chat.agent('starting')
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  expect(told).not.toContain('prompt approval')
  await chat.agent('ready')
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  expect(told.filter((event) => event === 'prompt approval')).toHaveLength(1)
})

it('asks nothing once Orca is quitting', async () => {
  const chat = await reopenedChat()
  const told = chat.connect(true)
  await chat.open()
  await chat.agent('ready')
  chat.delivery.stopDelivery()
  await chat.open()
  await chat.agent('ready')
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  expect(told).not.toContain('prompt approval')
})

it('waits for the next agent when this one is gone before the question is asked', async () => {
  const chat = await reopenedChat()
  const told = chat.connect(true)
  await chat.open()
  await chat.agent('ready')
  await chat.agent(null)
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  expect(told).not.toContain('prompt approval')
  await chat.agent('ready')
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  expect(told.filter((event) => event === 'prompt approval')).toHaveLength(1)
})

it('sends the words with the turn end itself when no stored reply can carry them', async () => {
  const chat = await reopenedChat({ conversation: SLACK_DM, outbox: false })
  chat.connect()
  chat.pane('waiting')
  await chat.open()
  await chat.agent('ready')
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  await chat.answerInOrca()
  await chat.committed()
  await chat.endTurn()
  chat.pane('done')
  await chat.committed()
  vi.useRealTimers()
  await vi.waitFor(() => expect(chat.sent.at(-1)?.kind).toBe('turn-ended'))
  expect(chat.sent.at(-1)).toMatchObject({ origin: 'delivery', lastAssistantMessage: ANSWER })
})

it('asks an app that joins during the start a question raised in that same start', async () => {
  const chat = await reopenedChat({ askedLater: true })
  await chat.open()
  await chat.agent('starting')
  await chat.askNow()
  await chat.committed()
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  const told = chat.connect(true)
  await chat.agent('ready')
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  expect(told.filter((event) => event === 'prompt approval')).toHaveLength(1)
})

it('tells the Home chat its turn ended when that turn showed as working before its request loaded', async () => {
  const chat = await reopenedChat({
    conversation: SLACK_DM,
    bot: { kind: 'bot-chat', botId: 'bot-1' }
  })
  const told = chat.connect()
  chat.pane('working')
  await chat.open()
  chat.pane('waiting')
  await chat.agent('ready')
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  await chat.answerInOrca()
  await chat.committed()
  await chat.endTurn()
  chat.pane('done')
  await chat.committed()
  vi.useRealTimers()
  await vi.waitFor(() => expect(chat.sent.at(-1)?.kind).toBe('turn-ended'))
  expect(told).toEqual(['snapshot none', 'turn-started', 'prompt approval', 'turn-ended'])
  expect(chat.filled).toMatchObject([{ stamps: [{ deliveryId: 'delivery-1' }], prose: ANSWER }])
})
