import { mkdtemp, rm } from 'node:fs/promises'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { orchestrationMailFixture } from '#shared/agent-session/orchestration-mail.test-fixture'
import { agentJournalTurnBody } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { createTrackedJournalOpener } from '../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { createStructuredAgentSessionLogger } from '../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { structuredAgentSessionCompactBody } from '../native-chat/agent-session-wire/operations/structured-agent-session-command-turn'
import { StructuredAgentSessionClientDelivery } from '../native-chat/agent-session-wire/publication/subscribers/structured-agent-session-client-delivery'
import { indexedStatusFeedSession } from '../native-chat/agent-session-wire/observations/testing/structured-agent-session-status-feed-test-session.test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ConversationEvent } from './external-conversation-events'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-link-index'
import type { EndedTurnReplies } from './external-conversation-reply-fill'
import { ExternalConversationSeam } from './external-conversation-seam'
import { quietSeamDeps } from './external-conversation-seam-deps.test-fixture'
import { asLocalBridge } from './external-conversation-watch-audiences'

const SESSION_ID = 'reopened-chat-1'
const FOLDER_ID = 'reopened-home-1'
const THREAD = { source: 'telegram' as const, externalId: '900001:dm' }
const IMESSAGE = { source: 'imessage' as const, externalId: 'imessage:sample' }
const SLACK_DM = { source: 'slack' as const, externalId: 'T01:D01:D01:U01' }
const DISCORD_THREAD = { source: 'discord' as const, externalId: '800001:800002' }
const GITHUB_THREAD = { source: 'github' as const, externalId: 'sample/garden#7' }
const LINEAR_THREAD = { source: 'linear' as const, externalId: 'sample-workspace:issue-1' }
const TEAMS_THREAD = {
  source: 'teams' as const,
  externalId: '00000000-0000-4000-8000-000000000001:sample-thread'
}
type Conversation =
  | typeof TEAMS_THREAD
  | typeof GITHUB_THREAD
  | typeof LINEAR_THREAD
  | typeof THREAD
  | typeof IMESSAGE
  | typeof SLACK_DM
  | typeof DISCORD_THREAD
/** Mail from a worker the conversation's own turn started. */
const { from: workerMail } = orchestrationMailFixture()
const WORKER_REPORT = {
  from: {
    ...workerMail,
    senders: workerMail.senders.map((sender) => ({ ...sender, toConversation: true as const }))
  }
}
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
  {
    typedInOrca,
    askedLater,
    reported
  }: { typedInOrca: boolean; askedLater: boolean; reported: boolean }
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
        : reported
          ? WORKER_REPORT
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
  const writeTurn = (over: boolean, outcome: 'success' | 'failure' = 'success') =>
    journal.appendItem(
      turnKey,
      agentJournalTurnBody({
        turnId: 'turn-1',
        userItemId: opener.itemId,
        startedAt: Date.now(),
        ...(over ? { state: 'completed', outcome, completedAt: Date.now() } : { state: 'running' })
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
  const endTurn = async (outcome?: 'success' | 'failure') => {
    await journal.appendItem(
      at(3),
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: ANSWER }] },
      { fence: 0, turnScope: { kind: 'turn', turnItemId: turnRow.itemId } }
    )
    await writeTurn(true, outcome)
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
  const compact = async () => {
    const clientMessageId = 'compact-1'
    await journal.appendSubmission({
      clientMessageId,
      payloadFingerprint: 'f'.repeat(64),
      body: structuredAgentSessionCompactBody(undefined, true),
      fence: 0,
      handoverRecorded: true,
      origin: 'host'
    })
    await journal.openCommand({ clientMessageId, submittedAt: Date.now(), ...inThread })
  }
  return { journal, promptId: asked?.itemId ?? '', askNow, answerInOrca, endTurn, compact }
}

/** A chat whose agent asked, then Orca restarted: it is opened first, its kept agent comes back after. */
async function reopenedChat({
  conversation = THREAD,
  bot = { kind: 'bot', botId: 'bot-1' },
  typedInOrca = false,
  askedLater = false,
  reported = false,
  outbox = true
}: {
  conversation?: Conversation
  bot?: ExternalConversationLink['bot']
  typedInOrca?: boolean
  askedLater?: boolean
  reported?: boolean
  outbox?: boolean
} = {}) {
  const { journal, promptId, askNow, answerInOrca, endTurn, compact } =
    await journalWithOpenApproval(conversation, { typedInOrca, askedLater, reported })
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
    mutations: {
      respondToPrompt: async () => ({ ok: false, refusal: { code: 'agent_session_not_attached' } })
    }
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
    updateFolderWorkspace: (_id, updates) => {
      Object.assign(folder, updates)
      return folder
    }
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
  const conversations = (seam = new ExternalConversationSeam(
    quietSeamDeps({
      store,
      receipts: new DeliveryReceipts(() => orchestration),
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
    })
  ))
  const sent: ConversationEvent[] = []
  const releases: (() => void)[] = []
  const connect = (localBridge = false, account?: string) => {
    const told: string[] = []
    const release = conversations.watch(
      localBridge ? asLocalBridge(host) : { ...host, account },
      (event) => {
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
      }
    )
    releases.push(release)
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
    releases,
    sent,
    filled,
    notified,
    promptId,
    askNow,
    answerInOrca,
    endTurn,
    compact,
    seam: conversations,
    store,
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

const ENDED = {
  kind: 'turn-ended' as const,
  worktreeId: 'workspace-1',
  paneKey: chatPaneKey(SESSION_ID),
  turnId: 1,
  stopReason: 'success' as const,
  at: 1,
  lastAssistantMessage: ANSWER
}

/** Approves and ends the running request, until `told` hears its end. */
async function finishRequest(
  chat: Awaited<ReturnType<typeof reopenedChat>>,
  told: string[],
  outcome?: 'success' | 'failure'
) {
  await chat.answerInOrca()
  await chat.committed()
  chat.pane('working')
  await chat.endTurn(outcome)
  chat.pane('done')
  await chat.committed()
  vi.useRealTimers()
  await vi.waitFor(() => expect(told.some((event) => event.startsWith('turn-ended'))).toBe(true))
  await new Promise(setImmediate)
}

it.each([
  { conversation: THREAD, outcome: 'success' as const },
  { conversation: THREAD, outcome: 'failure' as const },
  { conversation: IMESSAGE, outcome: 'success' as const },
  { conversation: IMESSAGE, outcome: 'failure' as const }
])(
  'asks and ends a $conversation.source request once after account changes ($outcome), telling the old cloud nothing',
  async ({ conversation, outcome }) => {
    const chat = await reopenedChat({ conversation, askedLater: true })
    chat.pane('working')
    await chat.open()
    await chat.agent('ready')
    const cloud = chat.connect()
    const local = chat.connect(true)
    await vi.advanceTimersByTimeAsync(HOLD_MS)
    const cloudBefore = [...cloud]

    for (let change = 0; change < 3; change += 1) {
      chat.seam.resetAccount()
    }
    local.length = 0
    chat.sent.length = 0
    await chat.askNow()
    chat.pane('waiting')
    await chat.committed()
    await vi.advanceTimersByTimeAsync(HOLD_MS)
    expect(local.filter((event) => event === 'prompt approval')).toHaveLength(1)

    await finishRequest(chat, local, outcome)
    const ends = chat.sent.filter((event) => event.kind === 'turn-ended')
    expect(ends).toMatchObject([{ conversation, stopReason: outcome }])
    expect(chat.filled).toMatchObject([{ prose: ANSWER }])
    expect(cloud).toEqual(cloudBefore)
  }
)

it.each(
  [SLACK_DM, DISCORD_THREAD, GITHUB_THREAD, LINEAR_THREAD, TEAMS_THREAD].flatMap((conversation) =>
    ['switching', 'signing out and in'].map((change) => ({ conversation, change }))
  )
)(
  "keeps an account's $conversation.source answers from the next account after $change",
  async ({ conversation, change }) => {
    // No saved-reply table: the turn's end itself carries the answer.
    const chat = await reopenedChat({ conversation, outbox: false })
    chat.pane('waiting')
    await chat.open()
    await chat.agent('ready')
    const local = chat.connect(true)
    const first = chat.connect(false, 'user-a')
    await vi.advanceTimersByTimeAsync(HOLD_MS)
    const held = { ...ENDED, conversation }

    const heardByFirst = [...first]
    chat.seam.resetAccount()
    if (change !== 'switching') {
      expect(chat.seam.tellTurnEnd(held)).toBe(false)
      chat.seam.resetAccount()
    }
    const other = chat.connect(false, 'user-b')
    expect(chat.seam.tellTurnEnd(held)).toBe(false)
    await chat.answerInOrca()
    await chat.committed()
    chat.pane('working')
    await chat.endTurn()
    chat.pane('done')
    await chat.committed()
    vi.useRealTimers()
    await vi.waitFor(() => expect(local).toContain('turn-ended'))
    expect(other).toEqual(['snapshot none'])

    chat.seam.resetAccount()
    const back = chat.connect(false, 'user-a')
    expect(chat.seam.tellTurnEnd(held)).toBe(true)
    expect(back).toContain('turn-ended')
    expect(other).toEqual(['snapshot none'])
    expect(first).toEqual(heardByFirst)
  }
)

it('tells the next account nothing of a chat that is deleted, or answered by a run, for the last one', async () => {
  const chat = await reopenedChat({ conversation: SLACK_DM })
  const run = { source: 'github' as const, externalId: 'sample/garden#8' }
  const local = chat.connect(true)
  chat.connect(false, 'user-a')
  chat.seam.resetAccount()
  const linked = chat.seam.adoptRun(
    run,
    {
      worktreeId: folderWorkspaceKey(FOLDER_ID),
      sessionId: 'run-session',
      agent: 'claude',
      bot: { kind: 'bot', botId: 'bot-1' },
      account: 'user-a'
    },
    'Sample run'
  )
  expect(linked).toBe(true)
  const other = chat.connect(false, 'user-b')
  chat.seam.goneChats.release(SLACK_DM)
  expect(local).toContain('unlinked')
  expect(other).toEqual(['snapshot none'])
  expect(chat.seam.tellTurnEnd({ ...ENDED, conversation: run })).toBe(false)
  expect(other).toEqual(['snapshot none'])
})

it.each(['before', 'while'])(
  'tells the next account no answer of a chat deleted while it is read, after a switch %s that',
  async (change) => {
    const chat = await reopenedChat({
      conversation: GITHUB_THREAD,
      askedLater: true,
      outbox: false
    })
    chat.pane('working')
    await chat.open()
    await chat.agent('ready')
    const local = chat.connect(true)
    chat.connect(false, 'user-a')
    await vi.advanceTimersByTimeAsync(HOLD_MS)
    let other: string[] = []
    const switchAccount = () => {
      chat.seam.resetAccount()
      other = chat.connect(false, 'user-b')
    }
    if (change === 'before') {
      switchAccount()
    }
    const current = chat.host.chat!.current()!
    const read = current.journalReads
    vi.spyOn(current, 'journalReads').mockImplementationOnce((id) => {
      if (change === 'while') {
        switchAccount()
      }
      chat.seam.goneChats.release(GITHUB_THREAD)
      return read(id)
    })
    await chat.endTurn()
    chat.pane('done')
    await chat.committed()
    vi.useRealTimers()
    await vi.waitFor(() => expect(local).toContain('turn-ended'))
    expect(local).toContain('unlinked')
    expect(other).toEqual(['snapshot none'])
  }
)

it('connects the cloud though an old chat cannot take its account, and tells it nothing of that chat', async () => {
  const chat = await reopenedChat({ conversation: GITHUB_THREAD, outbox: false })
  vi.spyOn(chat.store, 'updateFolderWorkspace').mockImplementation(() => {
    throw new Error('disk full')
  })
  const told: ConversationEvent[] = []
  const listed: unknown[] = []
  chat.seam.watch({ ...chat.host, account: 'user-a' }, (event) =>
    event.kind === 'snapshot' ? listed.push(...event.conversations) : told.push(event)
  )
  expect(chat.seam.tellTurnEnd({ ...ENDED, conversation: GITHUB_THREAD })).toBe(false)
  expect({ listed, told }).toEqual({ listed: [], told: [] })
})

it('puts a chat under the account that writes to it before the message starts its turn', async () => {
  const chat = await reopenedChat({ conversation: GITHUB_THREAD })
  chat.connect(false, 'user-a')
  chat.seam.resetAccount()
  let owner: string | undefined
  const ensure = async () => {
    owner = chat.seam.linkForSession(SESSION_ID)?.account
    return null
  }
  const host = { ...chat.host, chat: { ...chat.host.chat!, ensure }, account: 'user-b' }
  await chat.seam.send(host, GITHUB_THREAD, 'delivery-2', { text: 'And now?' })
  expect(owner).toBe('user-b')
})

it('loses no Telegram answer that is being read as the account changes', async () => {
  const chat = await reopenedChat({ askedLater: true })
  chat.pane('working')
  await chat.open()
  await chat.agent('ready')
  const told = chat.connect(true)
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  const current = chat.host.chat!.current()!
  const read = current.journalReads
  vi.spyOn(current, 'journalReads').mockImplementationOnce((id) => {
    chat.seam.resetAccount()
    return read(id)
  })
  await chat.endTurn()
  chat.pane('done')
  await chat.committed()
  vi.useRealTimers()
  await vi.waitFor(() => expect(told).toContain('turn-ended'))
  expect(chat.filled).toMatchObject([{ prose: ANSWER }])
})

it('stays stopped when a local bridge stops, or connectors go off, around an account change', async () => {
  const chat = await reopenedChat()
  chat.pane('waiting')
  await chat.open()
  await chat.agent('ready')
  const stopped = chat.connect(true)
  chat.seam.resetAccount()
  chat.releases[0]!()
  const running = chat.connect(true)
  const atStop = [...stopped]
  chat.seam.resetAccount()
  expect(stopped).toEqual(atStop)

  chat.seam.dispose('connectors_disabled')
  const atDispose = [...running]
  chat.seam.resetAccount()
  expect(running).toEqual(atDispose)
})

it.each([
  { opener: 'a Slack request', conversation: SLACK_DM, reported: false },
  { opener: 'a worker report', conversation: DISCORD_THREAD, reported: true }
])('never tells a conversation of an idle compact after $opener', async (last) => {
  const chat = await reopenedChat({ ...last, askedLater: true })
  await chat.endTurn()
  await chat.open()
  await chat.agent('ready')
  const told = chat.connect()
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  await chat.compact()
  await chat.committed()
  chat.pane('working')
  await vi.advanceTimersByTimeAsync(HOLD_MS)
  expect(told).toEqual(['snapshot none'])
})
