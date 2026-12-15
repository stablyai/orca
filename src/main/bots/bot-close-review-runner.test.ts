import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as BotHome from './bot-home'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BotLookAroundStore } from './bot-look-around-store'
import { toolFreeSession } from './bot-look-around-policy'
import type { AgentJournalSnapshot } from '../../shared/agent-session/journal/agent-session-journal-types'

const mocks = vi.hoisted(() => ({
  home: '',
  startConversation: vi.fn(),
  messagesSince: vi.fn(async (): Promise<Pick<AgentJournalSnapshot, 'items' | 'submissions'>> => ({
    items: [],
    submissions: []
  })),
  host: { deps: { store: { getConversation: vi.fn() } } },
  records: { getRecord: vi.fn(), listRecordsInWorkspace: vi.fn() }
}))

vi.mock('./bot-home', async () => ({
  ...(await vi.importActual<typeof BotHome>('./bot-home')),
  botHomeFolder: () => mocks.home
}))
vi.mock('./bot-chat-reads', () => ({
  botChatReads: () => ({ messagesSince: mocks.messagesSince })
}))
vi.mock('./bot-memory-tidy-up', () => ({
  ownerChatLines: () => [{ by: 'owner', text: 'Please keep replies concise.' }]
}))
vi.mock('./bot-memory-ops-pilot', () => ({ ownerTypedSegments: (text: string) => [text] }))
vi.mock('./bot-automation-sessions', () => ({
  botTurns: { running: () => false },
  runtimeBotAutomationSessions: () => ({ startConversation: mocks.startConversation })
}))
vi.mock('./bot-run-turn-watch', () => ({
  watchBotTurnEnds: () => ({
    next: async () => ({
      outcome: 'success',
      message: '{"guidance":["Prefers concise replies."]}'
    }),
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
  mocks.startConversation.mockResolvedValue({ sessionId: 'review-chat' })
  const runtimeValue = {
    requireStore: () => ({ getSettings: () => ({ learnFromClosedBotChats: true }) }),
    bots: { enabled: () => true, list: () => [bot] },
    lookAround: store
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these seams are mocked; the real runtime supplies the other service methods.
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test mocks all runtime members used by this runner.
  const runtime = runtimeValue as unknown as OrcaRuntimeService

  await reviewClosedBotChat(runtime, 'source-chat')
  await reviewClosedBotChat(runtime, 'source-chat')

  expect(mocks.startConversation).toHaveBeenCalledTimes(1)
  expect(mocks.startConversation.mock.calls[0]?.[1].text).toContain('Please keep replies concise.')
  expect(await readFile(join(folder, 'SOUL.md'), 'utf8')).toContain('- Prefers concise replies.')
  expect(await readFile(join(folder, 'SOUL.md'), 'utf8')).toContain('Existing manual text.')
  const reviewSession = store.get('bot-a').closeReviews?.[0]?.sessionId
  expect(reviewSession).toBeDefined()
  expect(store.botOfCloseReview(reviewSession!)).toBe('bot-a')
  expect(toolFreeSession('close-review')).toBe(true)
})
