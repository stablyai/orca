// An end op names its chat by lineage root, read from the chat store. A first request that names a
// /clear successor before the chat host is built must name it the way its repeat will, once built:
// the repeat gets the first answer, and the chat stays ended.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../core'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { seedTestAgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store-persistence.test-fixture'
import {
  closeTestAgentSessionRecordStores,
  ensureTestStructuredAgentSessionHost,
  openTestAgentSessionRecordStore
} from '../../agent-session/records/agent-session-record-store-test-harness'
import { stopStructuredAgentSessionRuntime } from '../../agent-session/installation/structured-agent-session-runtime'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { scriptedCodexTransport } from '../../agent-session/testing/scripted-codex-transport.test-fixture'
import { fakeCodex } from '../../orchestration/terminal-authority/structured-sessions/structured-chat-coordinator-fake-codex-fixture'
import {
  closeTestStores,
  createStore,
  testState
} from '../../../persistence/persistence-test-harness'
import { installBotChatEndGuards } from '../../../bots/chat-end/bot-chat-end-guards'
import { installChatCustodyGuard } from '../../orchestration/db/chat-custody-guard'
import { installStructuredAgentSessionTurnGate } from '../../../native-chat/agent-session-wire/operations/structured-agent-session-turn-gate'
import { BOT_END_CHAT_METHOD } from './bots-end-chat'

const ROOT = '7a1b2c3d-0000-4000-8000-000000000001'
const SUCCESSOR = '7a1b2c3d-0000-4000-8000-000000000002'
const BOT = makeTestBot({ id: 'bot-1', folderWorkspaceId: 'bot-home' })

let directory: string
let db: OrchestrationDb
let runtime: OrcaRuntimeService

/** A chat whose /clear continued it in SUCCESSOR, idle in the background, its agent exited. */
async function seedClearedChat(): Promise<void> {
  const location = { workspaceId: 'folder:bot-home', workspaceKind: 'folder' as const }
  const exited = agentSessionRecordFixture({ sessionId: SUCCESSOR, location })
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
      {
        ...exited,
        lease: {
          ...exited.lease,
          deathEvidence: { kind: 'exit-observed', detail: 'closed', observedAt: 1 }
        }
      }
    ]
  })
  const store = await openTestAgentSessionRecordStore(directory)
  await store.setSessionTabVisibility(SUCCESSOR, false, undefined, { background: true })
  await closeTestAgentSessionRecordStores()
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-end-op-key-'))
  testState.dir = directory
  await seedClearedChat()
  db = new OrchestrationDb(':memory:')
  runtime = new OrcaRuntimeService(createStore())
  runtime.setOrchestrationDb(db)
  vi.spyOn(runtime.bots, 'list').mockReturnValue([BOT])
  vi.spyOn(runtime.bots, 'assertEnabled').mockImplementation(() => undefined)
  vi.spyOn(runtime, 'currentLocalStructuredSessionPresentation').mockReturnValue(null)
  const codex = fakeCodex()
  // Nothing has built the chat host yet; the first chat use builds it over the saved chats.
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockImplementation(async () => {
    if (getStructuredAgentSessionHost()) {
      return
    }
    const host = await ensureTestStructuredAgentSessionHost({
      logger: createStructuredAgentSessionLogger(),
      stateDirectory: directory,
      hostId: 'local',
      claimKeyId: 'key-1',
      resolveWorkspacePath: async () => directory,
      resolveCodexCommand: () => ({ command: '/usr/local/bin/codex', prefixArgs: [] }),
      resolveLaunchArgs: () => [],
      resolveClaudeAuthPolicy: () => ({ account: 'managed' }),
      resolveEnvironment: async () => ({ PATH: '/usr/bin' }),
      ...scriptedCodexTransport(codex.openConnection)
    })
    await host.reconcileRestartLeases()
  })
})

afterEach(async () => {
  installBotChatEndGuards()
  installChatCustodyGuard(null)
  installStructuredAgentSessionTurnGate(null)
  vi.restoreAllMocks()
  await stopStructuredAgentSessionRuntime()
  db.close()
  await closeTestStores()
  await closeTestAgentSessionRecordStores()
  await rm(directory, { recursive: true, force: true })
})

describe('an end op naming a /clear successor', () => {
  it('is the same op before the chat host is built as on its repeat after', async () => {
    const context: RpcContext = { runtime, caller: { kind: 'desktop' } }
    const params = BOT_END_CHAT_METHOD.params.parse({
      opId: 'op-cold-1',
      botId: BOT.id,
      chat: SUCCESSOR,
      intent: 'end'
    })

    expect(await BOT_END_CHAT_METHOD.handler(params, context)).toEqual({
      outcome: 'ended',
      title: null
    })
    expect(await BOT_END_CHAT_METHOD.handler(params, context)).toEqual({
      outcome: 'ended',
      title: null
    })
    expect(getStructuredAgentSessionHost()?.deps.store.isSessionEnded(SUCCESSOR)).toBe(true)
  })
})
