// An end op names its chat by lineage root, read from the chat store. A first request that names a
// /clear successor before the chat store is open must name it the way its repeat will, once open.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../core'
import { OrcaRuntimeService } from '../../orca-runtime'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { seedTestAgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store-persistence.test-fixture'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStoreSlot
} from '../../agent-session/records/agent-session-record-store-test-harness'
import { retireAgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store-slot'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'

// The end itself, past the op's key: this test is about which op a request is. Each run answers
// with a new object, so only a replay of the first op answers with the same one.
vi.mock('../../../bots/chat-end/bot-chat-end', () => ({
  endBotChat: async () => ({ outcome: 'ended', title: null })
}))
// As the real one: the end builds the chat host, which opens the chat store.
vi.mock('../../../bots/bot-chat-session', async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  requireStructuredHost: async (host: {
    ensureStructuredAgentSessionHost: () => Promise<void>
  }) => {
    await host.ensureStructuredAgentSessionHost()
    return {}
  }
}))

const { BOT_END_CHAT_METHOD } = await import('./bots-end-chat')

const ROOT = '7a1b2c3d-0000-4000-8000-000000000001'
const SUCCESSOR = '7a1b2c3d-0000-4000-8000-000000000002'
const BOT = makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home' })

let directory: string
let runtime: OrcaRuntimeService

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-end-op-key-'))
  const location = { workspaceId: 'folder:bot-home', workspaceKind: 'folder' as const }
  await seedTestAgentSessionRecordStore(directory, {
    records: [
      agentSessionRecordFixture({
        sessionId: ROOT,
        location,
        conversationCommand: {
          command: 'clear',
          phase: 'committed',
          state: 'completed',
          callerKey: 'desktop',
          operationId: 'clear-1',
          replacementSessionId: SUCCESSOR
        }
      }),
      agentSessionRecordFixture({ sessionId: SUCCESSOR, location })
    ]
  })
  runtime = new OrcaRuntimeService()
  vi.spyOn(runtime.bots, 'list').mockReturnValue([BOT])
  vi.spyOn(runtime.bots, 'assertEnabled').mockImplementation(() => undefined)
  // Building the chat host opens the chat store first; nothing here has opened it yet.
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockImplementation(async () => {
    await openTestAgentSessionRecordStoreSlot({
      stateDirectory: directory,
      hostId: 'local',
      logger: createStructuredAgentSessionLogger(),
      legacySessionTabIds: []
    })
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await retireAgentSessionRecordStore(async (opened) => opened?.journalDatabase.close())
  await closeTestAgentSessionRecordStores()
  await rm(directory, { recursive: true, force: true })
})

describe('an end op naming a /clear successor', () => {
  it('is the same op on a runtime whose chat store was not open yet as on its repeat', async () => {
    const context: RpcContext = { runtime, caller: { kind: 'desktop' } }
    const params = BOT_END_CHAT_METHOD.params.parse({
      opId: 'op-cold-1',
      botId: BOT.id,
      chat: SUCCESSOR,
      intent: 'end'
    })

    const first = await BOT_END_CHAT_METHOD.handler(params, context)
    // The repeat is the same op: the op ledger replays its answer instead of refusing the id.
    expect(await BOT_END_CHAT_METHOD.handler(params, context)).toBe(first)
  })
})
