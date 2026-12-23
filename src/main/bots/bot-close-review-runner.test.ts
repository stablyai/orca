import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as BotHome from './bot-home'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BotLookAroundStore } from './bot-look-around-store'
import { toolFreeSession } from './bot-look-around-policy'
import type { AgentJournalSnapshot } from '../../shared/agent-session/journal/agent-session-journal-types'

const mocks = vi.hoisted(() => {
  const ownerSend = (id: string) => ({
    fence: 1,
    payloadFingerprint: 'f'.repeat(64),
    dispatchState: 'accepted' as const,
    providerItemId: id,
    reason: null,
    submittedAt: 1,
    resolvedAt: 1,
    clientMessageId: id,
    origin: 'client' as const,
    source: { kind: 'user' as const }
  })
  let reviewGate: Promise<{ outcome: 'success'; message: string }> | null = null
  const journal: Pick<AgentJournalSnapshot, 'cursor' | 'items' | 'submissions'> = {
    cursor: { epoch: 'source-epoch', sequence: 1 },
    items: [
      {
        itemId: 'owner-message-1',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: {
          kind: 'message',
          role: 'user',
          typedBy: { by: 'host' },
          blocks: [{ type: 'text', text: 'Please keep replies concise.' }]
        }
      }
    ],
    submissions: [ownerSend('owner-message-1')]
  }
  return {
    ownerSend,
    home: '',
    startConversation: vi.fn(),
    ownerLines: [{ by: 'owner' as const, text: 'Please keep replies concise.' }],
    reply: '{"guidance":["Prefers concise replies."]}',
    setReviewGate: (gate: Promise<{ outcome: 'success'; message: string }> | null) => {
      reviewGate = gate
    },
    nextReview: () => reviewGate ?? { outcome: 'success' as const, message: mocks.reply },
    journal,
    messagesSince: vi.fn(
      async (
        _sessionId?: string
      ): Promise<Pick<AgentJournalSnapshot, 'cursor' | 'items' | 'submissions'>> => ({
        ...mocks.journal,
        items: mocks.journal.items,
        submissions: mocks.journal.submissions
      })
    ),
    host: { deps: { store: { getConversation: vi.fn() } } },
    records: { getRecord: vi.fn(), listRecordsInWorkspace: vi.fn() },
    botTurnsRunning: vi.fn((_sessionId?: string) => false),
    release: vi.fn(async () => {})
  }
})

vi.mock('./bot-home', async () => ({
  ...(await vi.importActual<typeof BotHome>('./bot-home')),
  botHomeFolder: () => mocks.home
}))
vi.mock('./bot-chat-reads', () => ({
  botChatReads: () => ({ messagesSince: mocks.messagesSince })
}))
vi.mock('./bot-conversation-acts-for', () => ({ botHomeOfChat: () => 'owner' }))
vi.mock('./bot-memory-tidy-up', () => ({
  ownerChatLines: () => mocks.ownerLines
}))
vi.mock('./bot-memory-ops-pilot', () => ({ ownerTypedSegments: (text: string) => [text] }))
vi.mock('./bot-automation-sessions', () => ({
  botTurns: { running: mocks.botTurnsRunning },
  runtimeBotAutomationSessions: () => ({
    startConversation: mocks.startConversation,
    release: mocks.release
  })
}))
vi.mock('./bot-run-turn-watch', () => ({
  watchBotTurnEnds: () => ({
    next: async () => mocks.nextReview(),
    dispose: vi.fn()
  })
}))
vi.mock('./bot-chat-session', () => ({ requireStructuredHost: async () => ({}) }))
vi.mock('../runtime/orchestration/addressing/session-lineage/structured-session-lineage', () => ({
  readAgentSessionRecordStore: () => mocks.records
}))
vi.mock('../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => mocks.host
}))

import { reviewClosedBotChat } from './bot-close-review'

let folder: string | undefined

afterEach(async () => {
  if (folder) {
    await rm(folder, { recursive: true, force: true })
  }
  folder = undefined
  vi.clearAllMocks()
})

it('reviews only the owner chat, applies guidance, and does not rerun on duplicate close', async () => {
  folder = await mkdtemp(join(tmpdir(), 'orca-close-review-runner-'))
  mocks.home = folder
  await writeFile(join(folder, 'SOUL.md'), '# Bot\n\nExisting manual text.\n')
  const bot = { id: 'bot-a', folderWorkspaceId: 'bot-home', agent: 'antigravity' }
  const conversation = { location: { workspaceId: 'folder:bot-home' } }
  mocks.host.deps.store.getConversation.mockReturnValue(conversation)
  mocks.records.getRecord.mockReturnValue(conversation)
  mocks.records.listRecordsInWorkspace.mockReturnValue([{ sessionId: 'source-chat' }])
  const store = new BotLookAroundStore({ read: () => null, write: async () => {} }, () => {})
  mocks.startConversation.mockImplementation(async () => ({
    sessionId: `review-chat-${mocks.startConversation.mock.calls.length}`
  }))
  const runtimeValue = {
    requireStore: () => ({ getSettings: () => ({ learnFromClosedBotChats: true }) }),
    bots: { enabled: () => true, list: () => [bot] },
    lookAround: store
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these seams are mocked; the real runtime supplies the other service methods.
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test mocks all runtime members used by this runner.
  const runtime = runtimeValue as unknown as OrcaRuntimeService

  let finishFirstReview!: (value: { outcome: 'success'; message: string }) => void
  mocks.setReviewGate(
    new Promise((resolve) => {
      finishFirstReview = resolve
    })
  )
  const firstReview = reviewClosedBotChat(runtime, 'source-chat')
  await vi.waitFor(() => expect(mocks.startConversation).toHaveBeenCalledTimes(1))
  expect(mocks.startConversation.mock.calls[0]?.[1].text).toContain('Please keep replies concise.')
  const firstReviewSession = store.get('bot-a').closeReviews?.[0]?.sessionId
  expect(firstReviewSession).toBeDefined()
  expect(store.botOfCloseReview(firstReviewSession!)).toBe('bot-a')

  const secondOwnerMessage: AgentJournalSnapshot['items'][number] = {
    itemId: 'owner-message-2',
    revision: 1,
    sequence: 2,
    observedAt: 2,
    body: {
      kind: 'message',
      role: 'user',
      typedBy: { by: 'host' },
      blocks: [{ type: 'text', text: 'Always include one concrete example.' }]
    }
  }
  mocks.journal = {
    cursor: { epoch: 'source-epoch', sequence: 2 },
    items: [...mocks.journal.items, secondOwnerMessage],
    submissions: [...mocks.journal.submissions, mocks.ownerSend('owner-message-2')]
  }
  mocks.ownerLines = [
    { by: 'owner', text: 'Please keep replies concise.' },
    { by: 'owner', text: 'Always include one concrete example.' }
  ]
  mocks.reply =
    '{"guidance":["Include one concrete example."],"replacements":[{"from":"Prefers concise replies.","to":"Prefers detailed replies."}]}'

  const secondReview = reviewClosedBotChat(runtime, 'source-chat')
  await Promise.resolve()
  expect(mocks.startConversation).toHaveBeenCalledTimes(1)
  mocks.setReviewGate(null)
  finishFirstReview({ outcome: 'success', message: '{"guidance":["Prefers concise replies."]}' })
  await firstReview
  await secondReview
  const duplicateClose = reviewClosedBotChat(runtime, 'source-chat')
  await duplicateClose

  expect(mocks.startConversation).toHaveBeenCalledTimes(2)
  const soul = await readFile(join(folder, 'SOUL.md'), 'utf8')
  expect(soul).toContain('- Prefers detailed replies.')
  expect(soul).not.toContain('- Prefers concise replies.')
  expect(soul).toContain('- Include one concrete example.')
  expect(store.get('bot-a').closeReviews).toHaveLength(2)
  expect(store.get('bot-a').closeReviews?.[1]).toMatchObject({
    sourceSessionId: 'source-chat',
    inputVersion: expect.any(String),
    status: 'completed',
    settled: true
  })
  expect(store.botOfCloseReview(firstReviewSession!)).toBe('bot-a')
  const latestReviewSession = store.get('bot-a').closeReviews?.[1]?.sessionId
  expect(latestReviewSession).toBeDefined()
  expect(store.botOfCloseReview(latestReviewSession!)).toBe('bot-a')
  expect(toolFreeSession('close-review')).toBe(true)
})

it('records terminal provider failures as retryable and completes the replay after recovery', async () => {
  folder = await mkdtemp(join(tmpdir(), 'orca-close-review-retry-'))
  mocks.home = folder
  mocks.journal = {
    cursor: { epoch: 'retry-epoch', sequence: 1 },
    items: [
      {
        itemId: 'owner-message-retry',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: {
          kind: 'message',
          role: 'user',
          typedBy: { by: 'host' },
          blocks: [{ type: 'text', text: 'Please use detailed answers.' }]
        }
      }
    ],
    submissions: [mocks.ownerSend('owner-message-retry')]
  }
  mocks.ownerLines = [{ by: 'owner', text: 'Please use detailed answers.' }]
  mocks.reply = 'invalid provider response'
  mocks.host.deps.store.getConversation.mockReturnValue({
    location: { workspaceId: 'folder:bot-home' }
  })
  mocks.records.getRecord.mockReturnValue({ location: { workspaceId: 'folder:bot-home' } })
  mocks.records.listRecordsInWorkspace.mockReturnValue([{ sessionId: 'source-retry' }])
  const store = new BotLookAroundStore({ read: () => null, write: async () => {} }, () => {})
  mocks.startConversation.mockImplementation(async () => ({
    sessionId: `review-retry-${mocks.startConversation.mock.calls.length}`
  }))
  const runtimeValue = {
    requireStore: () => ({ getSettings: () => ({ learnFromClosedBotChats: true }) }),
    bots: {
      enabled: () => true,
      list: () => [{ id: 'bot-a', folderWorkspaceId: 'bot-home', agent: 'antigravity' }]
    },
    lookAround: store
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test mocks the runtime dependencies used by the runner.
  const runtime = runtimeValue as unknown as OrcaRuntimeService
  await writeFile(join(folder, 'SOUL.md'), '# Bot\n')

  await reviewClosedBotChat(runtime, 'source-retry')
  expect(store.get('bot-a').closeReviews?.[0]).toMatchObject({ status: 'failed', settled: false })
  expect(await readFile(join(folder, 'SOUL.md'), 'utf8')).toBe('# Bot\n')

  mocks.reply = '{"guidance":["Owner prefers detailed answers."],"replacements":[]}'
  await reviewClosedBotChat(runtime, 'source-retry')
  expect(mocks.startConversation).toHaveBeenCalledTimes(2)
  expect(store.get('bot-a').closeReviews?.[1]).toMatchObject({ status: 'completed', settled: true })
  expect(await readFile(join(folder, 'SOUL.md'), 'utf8')).toContain(
    '- Owner prefers detailed answers.'
  )
})

it('serializes different owner chats for one bot before recovering pending review sessions', async () => {
  folder = await mkdtemp(join(tmpdir(), 'orca-close-review-serialize-'))
  mocks.home = folder
  await writeFile(join(folder, 'SOUL.md'), '# Bot\n')
  const bot = { id: 'bot-a', folderWorkspaceId: 'bot-home', agent: 'antigravity' }
  const firstConversation = { location: { workspaceId: 'folder:bot-home' } }
  mocks.host.deps.store.getConversation.mockReturnValue(firstConversation)
  mocks.records.getRecord.mockReturnValue(firstConversation)
  mocks.records.listRecordsInWorkspace.mockReturnValue([
    { sessionId: 'source-one' },
    { sessionId: 'source-two' }
  ])
  mocks.journal = {
    cursor: { epoch: 'shared-bot-epoch', sequence: 1 },
    items: [
      {
        itemId: 'message-one',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: {
          kind: 'message',
          role: 'user',
          typedBy: { by: 'host' },
          blocks: [{ type: 'text', text: 'One owner rule.' }]
        }
      }
    ],
    submissions: [mocks.ownerSend('message-one')]
  }
  const secondMessage: AgentJournalSnapshot['items'][number] = {
    itemId: 'message-two',
    revision: 1,
    sequence: 2,
    observedAt: 2,
    body: {
      kind: 'message',
      role: 'user',
      typedBy: { by: 'host' },
      blocks: [{ type: 'text', text: 'A second owner rule.' }]
    }
  }
  mocks.messagesSince.mockImplementation(async (sessionId) => ({
    ...mocks.journal,
    ...(sessionId === 'source-two'
      ? {
          cursor: { epoch: 'shared-bot-epoch', sequence: 2 },
          items: [...mocks.journal.items, secondMessage],
          submissions: [...mocks.journal.submissions, mocks.ownerSend('message-two')]
        }
      : {})
  }))
  mocks.ownerLines = [{ by: 'owner', text: 'One owner rule.' }]
  mocks.reply = '{"guidance":["One owner rule."]}'
  let runningSession: string | null = null
  mocks.release.mockClear()
  let finishFirst!: (value: { outcome: 'success'; message: string }) => void
  mocks.setReviewGate(
    new Promise((resolve) => {
      finishFirst = resolve
    })
  )
  const nextReview = mocks.nextReview
  mocks.nextReview = async () => {
    const result = await nextReview()
    runningSession = null
    return result
  }
  mocks.startConversation.mockImplementation(async (_bot, options) => {
    runningSession = options.sessionId
    return { sessionId: options.sessionId }
  })
  const runtimeValue = {
    requireStore: () => ({ getSettings: () => ({ learnFromClosedBotChats: true }) }),
    bots: { enabled: () => true, list: () => [bot] },
    lookAround: new BotLookAroundStore({ read: () => null, write: async () => {} }, () => {})
  }
  const store = runtimeValue.lookAround
  mocks.botTurnsRunning.mockImplementation((id) => runningSession === id)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test mocks runtime dependencies used by the runner.
  const runtime = runtimeValue as unknown as OrcaRuntimeService

  const first = reviewClosedBotChat(runtime, 'source-one')
  await vi.waitFor(() => expect(mocks.startConversation).toHaveBeenCalledTimes(1))
  const second = reviewClosedBotChat(runtime, 'source-two')
  await Promise.resolve()
  expect(mocks.startConversation).toHaveBeenCalledTimes(1)
  expect(mocks.release).not.toHaveBeenCalled()
  runningSession = null
  finishFirst({ outcome: 'success', message: '{"guidance":["One owner rule."]}' })
  await first
  await second
  expect(mocks.startConversation).toHaveBeenCalledTimes(2)
  expect(mocks.release).toHaveBeenCalledTimes(2)
  expect(store.get('bot-a').closeReviews?.every((review) => review.status === 'completed')).toBe(
    true
  )
})
