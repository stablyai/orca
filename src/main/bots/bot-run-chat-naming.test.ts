import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import {
  createRestTestRig,
  type RestTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createStructuredAgentSessionLogger } from '../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createStructuredChatNamingHandler } from '../native-chat/structured-chat-naming'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OWNER_ACTS_FOR } from '../../shared/bots/bot-acts-for'
import { runtimeBotAutomationSessions } from './bot-automation-sessions'
import { startBotSession } from './bot-chat-session'

let rig: RestTestRig | undefined

// A bot's start mints its operation id on the clock the rig's host admits it by.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: HOST_TEST_NOW })
})

afterEach(async () => {
  vi.useRealTimers()
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
})

const bot = makeTestBot({ agent: 'codex' })

/** The real chat host and automatic naming; the model call, the agent and the workspace lookup are stood in. */
async function bots() {
  const generated: string[] = []
  const naming = createStructuredChatNamingHandler({
    getStore: () => rig?.store ?? null,
    getSettings: () => ({}),
    readFirstPrompt: (id, startedAt) => rig!.host.namingPrompt(id, startedAt),
    readJournalFirstPrompt: (id) => rig!.host.namingPrompt(id),
    workerTaskTitle: () => null,
    generate: async (record) => {
      generated.push(record.sessionId)
      return { name: 'Generated title' }
    },
    onNamed: () => {},
    logger: createStructuredAgentSessionLogger()
  })
  const running = await createRestTestRig({
    onSessionStatusChanged: naming,
    conversationNaming: naming
  })
  rig = running
  setStructuredAgentSessionHost(running.host)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a bot conversation's start reads only these
  const runtime = {
    ensureStructuredAgentSessionHost: async () => {},
    requireStore: () => ({ getSettings: () => ({}) }),
    getOrchestrationDb: () => ({ recordBotConversationActsFor: () => {} }),
    acquireWorktreeChatLease: async () => () => {},
    resolveStructuredAgentSessionCreateIntent: async ({
      envelope
    }: {
      envelope: { sessionId: string }
    }) => ({
      envelope,
      location: HOST_TEST_LOCATION,
      provider: 'codex',
      agent: 'codex',
      accountHome: { variable: 'CODEX_HOME', path: '/home/dev/.codex' },
      runtimeKind: 'native'
    })
  } as unknown as OrcaRuntimeService
  return { generated, running, runtime }
}

it('spends no title call on a run that is given its name or an ordinary chat', async () => {
  const { generated, running, runtime } = await bots()
  const run = await runtimeBotAutomationSessions(runtime).startConversation(bot, {
    text: 'Look around: find what is waiting on your owner',
    title: 'Look around',
    actsFor: { actsFor: [...OWNER_ACTS_FOR] }
  })
  const chat = await startBotSession(runtime, bot, {
    background: true,
    message: { text: 'Plan the release', clientMessageId: randomUUID() }
  })

  await vi.waitFor(() =>
    expect(running.store.getRecord(chat)?.conversationName).toBe('Plan the release')
  )
  // Naming is decided on a chat's first working status, so the run had its chance.
  await vi.waitFor(() =>
    expect(running.statusEvents).toContainEqual({
      type: 'status',
      session: expect.objectContaining({ sessionId: run.sessionId, status: 'working' })
    })
  )
  expect(generated).toEqual([])
  expect(running.store.getRecord(run.sessionId)).toMatchObject({
    conversationName: 'Look around',
    conversationNameSource: 'user'
  })
})
