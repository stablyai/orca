import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import { applyBotUpdates, type BotUpdateParams } from '../../shared/rpc-contract/bots-params'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_SESSION as SESSION,
  hostTestMessage,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createRestTestRig,
  type RestTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import {
  readPersistedTestAgentSessionStore,
  seedTestAgentSessionRecordStore
} from '../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { BOT_METHODS } from '../runtime/rpc/methods/bots'
import { botChatSessions, runtimeBotChats } from './bot-chat-session'
import { botStartOptions } from './bot-start-options'

const INITIAL_OPTIONS = { interactionMode: 'plan', effort: 'low', model: 'gpt-previous' }
const PICKED_LAUNCH = { model: 'gpt-next', options: { effort: 'high' } }
const BOT = makeTestBot({ chatSessionId: SESSION })
let rig: RestTestRig | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

async function freshRig(): Promise<RestTestRig> {
  rig = await createRestTestRig({ idleSweep: { intervalMs: 3_600_000 } })
  return rig
}

async function savedChat(overrides: Partial<AgentSessionRecord> = {}) {
  const current = await freshRig()
  const record = agentSessionRecordFixture({
    sessionId: SESSION,
    provider: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: '/home/dev/.codex' },
    permissionMode: 'ask',
    options: INITIAL_OPTIONS,
    ...overrides
  })
  await seedTestAgentSessionRecordStore(current.root, { records: [record] })
  const host = await current.restart()
  const publishStatus = vi.spyOn(host.reads, 'publishStatus')
  return { ...current, publishStatus }
}

function directSync(
  { host }: RestTestRig,
  desired: Record<string, string> = { model: 'gpt-next' }
) {
  const unexpected = async (): Promise<never> => {
    throw new Error('Sync must preserve the Home Chat')
  }
  return botChatSessions({
    bots: { list: () => [BOT], setChatSession: unexpected },
    host: async () => host,
    createChat: unexpected,
    showTab: unexpected,
    closeChat: unexpected,
    dropUnreadMail: unexpected,
    resolveEmptyChatOptions: () => desired
  }).syncEmptyLaunch(BOT.id)
}

function botRpc({ host }: RestTestRig, initialBot = BOT) {
  let bot = initialBot
  const runtime = new OrcaRuntimeService(null)
  setStructuredAgentSessionHost(host)
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  vi.spyOn(runtime, 'structuredAgentSessionLaunchSeedOptions').mockReturnValue({
    model: 'gpt-chat-default',
    effort: 'medium',
    serviceTier: 'flex',
    [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: 'auto'
  })
  vi.spyOn(runtime.bots, 'enabled').mockReturnValue(true)
  vi.spyOn(runtime.bots, 'list').mockImplementation(() => [bot])
  vi.spyOn(runtime.bots, 'setChatSession').mockImplementation(async (_id, sessionId) => {
    bot = { ...bot, chatSessionId: sessionId }
    return bot
  })
  vi.spyOn(runtime.bots, 'update').mockImplementation(async (_id, edit) => {
    const updates = typeof edit === 'function' ? edit(bot) : edit
    bot = updates ? applyBotUpdates(bot, updates) : bot
    return bot
  })
  const dispatcher = new RpcDispatcher({ runtime, methods: BOT_METHODS })
  const update = (updates: BotUpdateParams['updates']) =>
    dispatcher.dispatch(
      {
        id: 'update',
        authToken: 'local',
        method: 'bots.update',
        params: { botId: BOT.id, updates }
      },
      { caller: { kind: 'desktop' } }
    )
  return { runtime, update }
}

describe('blank Home Chat launch sync', () => {
  it('publishes new model and effort from bots.update on an unloaded chat and restores defaults on null', async () => {
    const savedOptions = { ...INITIAL_OPTIONS, personality: 'pragmatic' }
    const current = await savedChat({ options: savedOptions })
    const { runtime, update } = botRpc(current)
    expect(current.host.hasSession(SESSION)).toBe(false)

    expect(await update({ sidebarOrder: 4 })).toMatchObject({ ok: true })
    expect(current.store.getRecord(SESSION)?.options).toEqual(savedOptions)
    expect(current.host.hasSession(SESSION)).toBe(false)
    expect(current.publishStatus).not.toHaveBeenCalled()

    expect(await update({ launch: PICKED_LAUNCH })).toMatchObject({ ok: true })
    const picked = (await readPersistedTestAgentSessionStore(current.root)).records[SESSION]
    expect(picked.permissionMode).toBe('ask')
    expect(current.store.getConversation(SESSION)?.neverStarted).toBe(true)
    expect(picked.options).toEqual({
      model: 'gpt-next',
      effort: 'high',
      interactionMode: 'plan',
      personality: 'pragmatic'
    })
    await vi.waitFor(() =>
      expect(current.statusEvents).toContainEqual({
        type: 'status',
        session: expect.objectContaining({ sessionId: SESSION, model: 'gpt-next', effort: 'high' })
      })
    )

    const cleared = await update({ launch: null })
    expect(cleared).toMatchObject({ ok: true, result: { bot: { id: BOT.id } } })
    expect(runtime.bots.list()[0].launch).toBeUndefined()
    const record = (await readPersistedTestAgentSessionStore(current.root)).records[SESSION]
    expect(record.permissionMode).toBe('ask')
    expect(record.options).toEqual({
      model: 'gpt-chat-default',
      effort: 'medium',
      serviceTier: 'flex',
      interactionMode: 'plan',
      personality: 'pragmatic'
    })
    await vi.waitFor(() =>
      expect(current.statusEvents).toContainEqual({
        type: 'status',
        session: expect.objectContaining({
          sessionId: SESSION,
          model: 'gpt-chat-default',
          effort: 'medium'
        })
      })
    )
    await expect(runtimeBotChats(runtime).syncEmptyLaunch(BOT.id)).resolves.toBe(false)
    expect(current.publishStatus.mock.calls).toEqual([[SESSION], [SESSION]])
  })

  it('syncs an RPC launch update that saves while the first Home Chat is being created', async () => {
    const current = await freshRig()
    const { host, store, clock } = current
    const { runtime, update } = botRpc(current, {
      ...BOT,
      chatSessionId: null,
      launch: { model: 'gpt-previous' }
    })
    const savingPointer = Promise.withResolvers<string>()
    const releasePointer = Promise.withResolvers<void>()
    const chats = botChatSessions({
      bots: {
        list: () => runtime.bots.list(),
        setChatSession: async (botId, sessionId) => {
          savingPointer.resolve(sessionId)
          await releasePointer.promise
          return runtime.bots.setChatSession(botId, sessionId)
        }
      },
      host: async () => host,
      createChat: async (bot, sessionId) => {
        await store.founding.commit({
          sessionId,
          location: HOST_TEST_LOCATION,
          provider: bot.agent,
          accountHome: { variable: 'CODEX_HOME', path: '/home/dev/.codex' },
          options: botStartOptions(() => ({}), bot, false),
          expectedFence: null,
          spawnToken: '',
          claimKeyId: 'key-1',
          handoffOperationId: null,
          probe: { outcome: 'reservation-unused' },
          operation: {
            callerKey: 'owner',
            operationId: hostTestOperationId(),
            fingerprint: 'create'
          },
          now: clock.now
        })
      },
      showTab: async () => {},
      closeChat: async () => {
        throw new Error('First creation has no Home Chat to close')
      },
      dropUnreadMail: async () => {}
    })

    const opening = chats.ensure(BOT.id)
    const sessionId = await Promise.race([savingPointer.promise, opening])
    const updating = update({ launch: PICKED_LAUNCH })
    try {
      await vi.waitFor(() =>
        expect(runtime.bots.list()[0]).toMatchObject({ chatSessionId: null, launch: PICKED_LAUNCH })
      )
      expect(store.getConversation(sessionId)).toMatchObject({ options: { model: 'gpt-previous' } })
    } finally {
      releasePointer.resolve()
    }
    const [opened, response] = await Promise.all([opening, updating])
    expect(opened).toBe(sessionId)
    expect(response).toMatchObject({ ok: true })
    expect(runtime.bots.list()[0].chatSessionId).toBe(sessionId)
    expect(store.getConversation(sessionId)).toMatchObject({
      neverStarted: true,
      options: { model: 'gpt-next', effort: 'high' }
    })
  })

  it('returns false without installing the host for a bot with no Home Chat', async () => {
    const runtime = new OrcaRuntimeService(null)
    vi.spyOn(runtime.bots, 'list').mockReturnValue([{ ...BOT, chatSessionId: null }])
    const install = vi
      .spyOn(runtime, 'ensureStructuredAgentSessionHost')
      .mockResolvedValue(undefined)
    await expect(runtimeBotChats(runtime).syncEmptyLaunch(BOT.id)).resolves.toBe(false)
    expect(install).not.toHaveBeenCalled()
  })

  it('treats identical entries in a different order as a no-op', async () => {
    const current = await savedChat()
    await expect(
      directSync(current, { model: 'gpt-previous', effort: 'low', interactionMode: 'plan' })
    ).resolves.toBe(false)
    expect(current.publishStatus).not.toHaveBeenCalled()
  })

  it.each<[string, Partial<AgentSessionRecord>]>([
    [
      'a started chat',
      { lease: { ...agentSessionRecordFixture({ sessionId: SESSION }).lease, runtimeFence: 2 } }
    ],
    ['a last turn', { lastTurn: { state: 'settled', at: 1 } }],
    [
      'a fork',
      {
        forkedFrom: { sessionId: 'fork-source', itemId: 'item-1', childBoundary: { kind: 'start' } }
      }
    ],
    [
      'a cleared chat',
      {
        conversationCommand: {
          command: 'clear',
          state: 'completed',
          replacementSessionId: 'clear-successor',
          operationId: 'clear-op',
          callerKey: 'owner',
          phase: 'committed'
        }
      }
    ],
    [
      'a mismatched provider',
      {
        provider: 'claude',
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude' }
      }
    ]
  ])('leaves options alone for %s without loading its journal', async (_name, overrides) => {
    const current = await savedChat(overrides)
    await expect(directSync(current)).resolves.toBe(false)
    expect(current.store.getRecord(SESSION)?.options).toEqual(INITIAL_OPTIONS)
    expect(current.host.hasSession(SESSION)).toBe(false)
    expect(current.publishStatus).not.toHaveBeenCalled()
  })

  const message = hostTestMessage('Use the prior model')
  const submission = {
    clientMessageId: 'sent',
    fence: 1,
    origin: 'client' as const,
    body: message,
    payloadFingerprint: agentSessionSendBodyFingerprint(SESSION, message)
  }

  it('checks the admitted send counter before reading the journal', async () => {
    const current = await savedChat()
    const { host, store } = current
    const { journal } = await host.conversation(SESSION)
    await journal.appendSubmission(submission, undefined, store.submissionReceipt(SESSION))
    expect(store.admittedSendCount(SESSION)).toBe(1)
    const open = vi.spyOn(host, 'conversation')
    await expect(directSync(current)).resolves.toBe(false)
    expect(open).not.toHaveBeenCalled()
    expect(store.getRecord(SESSION)?.options).toEqual(INITIAL_OPTIONS)
    expect(current.publishStatus).not.toHaveBeenCalled()
  })

  it.each<[string, (current: RestTestRig) => Promise<unknown>]>([
    [
      'a submitted message',
      async ({ host }) => {
        const { journal } = await host.conversation(SESSION)
        return journal.appendSubmission(submission)
      }
    ],
    [
      'a queued message',
      async ({ host }) => {
        const { journal } = await host.conversation(SESSION)
        return journal.queuedMessages.insert({ messageId: 'queued', body: message })
      }
    ]
  ])('leaves options alone when the blank record has %s', async (_name, seed) => {
    const current = await savedChat()
    await seed(current)
    expect(current.store.getConversation(SESSION)?.neverStarted).toBe(true)
    await expect(directSync(current)).resolves.toBe(false)
    expect(current.store.getRecord(SESSION)?.options).toEqual(INITIAL_OPTIONS)
    expect(current.publishStatus).not.toHaveBeenCalled()
  })

  it('protects a Home Chat with visible history from an Orca status line', async () => {
    const current = await savedChat()
    const { host, store, clock } = current
    const { journal } = await host.conversation(SESSION)
    const destination = await host.captureAgentStartDestination(SESSION)
    expect(destination).not.toBeNull()
    expect(
      await host.appendAgentStart(
        destination!,
        { messageId: 'look-around', body: { kind: 'status', text: 'Look around turned off' } },
        clock.now
      )
    ).toBe(true)
    expect(await journal.reads.hasItems()).toBe(true)
    expect(await journal.reads.sendFingerprints()).toEqual([])
    expect(await journal.queuedMessages.list()).toEqual([])
    expect(store.getConversation(SESSION)?.neverStarted).toBe(true)
    await expect(directSync(current)).resolves.toBe(false)
    expect(store.getRecord(SESSION)?.options).toEqual(INITIAL_OPTIONS)
    expect(current.publishStatus).not.toHaveBeenCalled()
  })

  it('leaves the saved options alone if the journal closes before the session lane is acquired', async () => {
    const current = await savedChat()
    const { host, store } = current
    const open = host.conversation
    vi.spyOn(host, 'conversation').mockImplementationOnce(async (sessionId) => {
      const session = await open(sessionId)
      await host.close(sessionId, 'user-close')
      expect(session.journal.isClosed).toBe(true)
      return session
    })
    await expect(directSync(current)).resolves.toBe(false)
    expect(store.getConversation(SESSION)?.neverStarted).toBe(true)
    expect(store.getRecord(SESSION)?.options).toEqual(INITIAL_OPTIONS)
    expect(current.publishStatus).not.toHaveBeenCalled()
  })

  it('keeps the bots.update result when a concurrent owner reservation moves the session fence', async () => {
    const current = await savedChat()
    const { store, clock } = current
    const original = store.replaceSessionOptions
    vi.spyOn(store, 'replaceSessionOptions').mockImplementationOnce(async (replacement) => {
      const record = store.requireWritableRecord(SESSION)
      await store.reserveOwner({
        sessionId: SESSION,
        location: record.location,
        provider: record.provider,
        accountHome: record.accountHome,
        expectedFence: replacement.fence,
        spawnToken: 'another-owner',
        claimKeyId: 'key-1',
        handoffOperationId: null,
        probe: { outcome: 'reservation-unused' },
        operation: {
          callerKey: 'owner',
          operationId: hostTestOperationId(),
          fingerprint: 'reserve'
        },
        now: clock.now
      })
      return original(replacement)
    })
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { update } = botRpc(current)
    expect(await update({ launch: PICKED_LAUNCH })).toMatchObject({
      ok: true,
      result: { bot: { launch: PICKED_LAUNCH } }
    })
    expect(store.getConversation(SESSION)).toMatchObject({
      currentFence: 2,
      options: INITIAL_OPTIONS
    })
    expect(current.publishStatus).not.toHaveBeenCalled()
    expect(warned).toHaveBeenCalledWith(
      '[bots] syncing empty Home Chat launch failed:',
      expect.objectContaining({
        refusal: expect.objectContaining({ details: { reason: 'leaseMoved' } })
      })
    )
  })
})
