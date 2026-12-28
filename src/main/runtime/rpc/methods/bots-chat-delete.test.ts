import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import type { Automation } from '#shared/automations/automation-definition'
import { OWNER_ACTS_FOR } from '#shared/bots/access/bot-acts-for'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import { BotUpdate } from '#shared/rpc-contract/bots-params'
import { PeerMailItem } from '#shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { BotController, type BotControllerDependencies } from '../../../bots/core/bot-controller'
import {
  addOpenItem,
  asyncItemsRemote,
  asRuntime,
  asStub,
  attachChat,
  botLoc,
  HOME,
  makeAuto,
  makeBot,
  TASK_CHAT
} from '../../../bots/chats/bot-finished-chat-close.test-fixture'
import { localBotHomeFilesystem } from '../../../bots/workspaces/bot-home'
import { BotItemsStore } from '../../../bots/items/bot-items-store'
import { BotItemWriteRevisions } from '../../../bots/items/bot-item-write-revisions'
import { botToolRelay } from '../../../bots/tool-relay/bot-tool-relay'
import { journalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads'
import { SqlAgentSessionJournal } from '../../../native-chat/agent-session-journal/store/journal-sql-store'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createQueuedMessageTestRig } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  closeTestStores,
  createStore,
  testState,
  writeDataFile
} from '../../../persistence/persistence-test-harness'
import { fixture as delayedProfile } from '../../../persistence/loading-store/profile-writing/profile-state-delayed-authority-fixture'
import { orchestrationReader } from '../../orchestration/db/reader-worker/orchestration-reader-client'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../../orchestration/db/reader-worker/orchestration-reader-entry'
import type { OrchestrationReaderRequest } from '../../orchestration/db/reader-worker/orchestration-reader-protocol'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { clientEnvironmentId } from '../../orchestration/federation/client-asks/client-ask-environment'
import { queueClientItem } from '../../orchestration/federation/client-asks/client-ask-queue'
import { importPairedServerItem } from '../../orchestration/federation/paired-server-asks/paired-server-ask-import'
import {
  recordPeerQuestionOut,
  settlePeerQuestionsOut
} from '../../orchestration/federation/peer-mail/peer-questions-out'
import type { RpcContext } from '../core'
import { readBotChats } from './bots/chats/chat-list'
import { updateBot } from './bots-update'
import {
  sessionCaller,
  usePairedServerRig
} from './orchestration/federation/paired-server-rig.test-fixture'

const bot = makeBot()
let profile: ReturnType<typeof createStore>
const bots = new BotController(
  asStub<BotControllerDependencies>({
    getStore: () => profile,
    botsRoot: () => testState.dir,
    filesystem: localBotHomeFilesystem,
    notifyBotsWritten: () => {}
  })
)

function setPermission(allowChatDeletion: boolean, context: Partial<RpcContext> = {}) {
  return updateBot(
    BotUpdate.parse({ botId: bot.id, updates: { allowChatDeletion } }),
    asStub<RpcContext>({ runtime: { bots }, caller: { kind: 'desktop' }, ...context })
  )
}

function setupProfile(initial = bot): void {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-bot-delete-'))
  writeDataFile({ ...getDefaultPersistedState(testState.dir), bots: [initial] })
  profile = createStore()
  onTestFinished(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })
}

it('only lets the owner grant deletion', async () => {
  setupProfile()
  for (const context of [
    { caller: { kind: 'local-cli' as const } },
    { caller: { kind: 'paired-device' as const, deviceId: 'phone', agent: true as const } },
    { callerScope: { kind: 'bot-share' as const, accountId: 'other', botId: bot.id } },
    { caller: undefined }
  ]) {
    await expect(setPermission(true, context)).rejects.toThrow(/owner/)
  }
  expect(bots.list()[0]?.allowChatDeletion).toBeUndefined()
})

it.each([true, false])(
  'persists allowChatDeletion=%s before acknowledging the edit',
  async (enabled) => {
    setupProfile({ ...bot, allowChatDeletion: !enabled })
    expect(bots.list()[0]?.allowChatDeletion).toBe(!enabled)
    await setPermission(enabled)
    await closeTestStores()
    profile = createStore()
    expect(bots.list()[0]?.allowChatDeletion).toBe(enabled)
  }
)

it.each([true, false])(
  'lists the confirmed permission and blocks deletion while saving allowChatDeletion=%s',
  async (enabled) => {
    const { store, authority, readState } = await delayedProfile()
    profile = store
    testState.dir = store.getProfileStorageDirectory()
    profile.saveBot(bot)
    await setPermission(!enabled)
    const gate = authority.pause()
    authority.failNextWrite()
    const edit = setPermission(enabled)
    await Promise.race([gate.started.promise, edit])
    const listed = bots.listing().bots[0]?.allowChatDeletion
    const effective = bots.list()[0]?.allowChatDeletion
    gate.finish.resolve()
    await expect(edit).rejects.toThrow('profile_state_write_failed')
    expect(listed).toBe(!enabled)
    expect(effective).toBe(false)
    expect(bots.listing().bots[0]?.allowChatDeletion).toBe(!enabled)
    expect(bots.list()[0]?.allowChatDeletion).toBe(!enabled)
    expect(readState().bots[0].allowChatDeletion).toBe(!enabled)
    await setPermission(enabled)
    expect(bots.listing().bots[0]?.allowChatDeletion).toBe(enabled)
    expect(bots.list()[0]?.allowChatDeletion).toBe(enabled)
    expect(readState().bots[0].allowChatDeletion).toBe(enabled)
  }
)

// The paired-server fixture warms its reader before the test body runs.
beforeEach(() => {
  const reader = vi
    .spyOn(orchestrationReader(), 'readFile')
    .mockImplementation(async (path, read, args) => {
      const response = handleOrchestrationRead(
        asStub<OrchestrationReaderRequest>({ id: 1, path, read, args })
      )
      if (!response.ok) {
        throw new Error(response.error)
      }
      return asStub<never>(response.value)
    })
  return () => {
    reader.mockRestore()
    closeOrchestrationReader()
  }
})

async function setupDeletion() {
  setupProfile()
  const { BOT_CHAT_DELETE_METHOD } =
    await import('./structured-sessions/conversation/structured-agent-session-delete-method')
  const rig = await createQueuedMessageTestRig({ sessionId: TASK_CHAT, location: botLoc() })
  const { host, store } = rig
  const items = BotItemsStore.open(join(testState.dir, 'items.sqlite'))
  const db = new OrchestrationDb(join(testState.dir, 'orchestration.db'))
  setStructuredAgentSessionHost(host)
  onTestFinished(async () => {
    setStructuredAgentSessionHost(null)
    await host.releaseIdleSession(HOME)
    await rig.dispose()
    db.close()
    items.dispose()
    botToolRelay.close()
  })
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(TASK_CHAT)?.child?.phase).toBe('ready')
  )
  expect(await attachChat(host, HOME, 'thread-home')).toMatchObject({ ok: true })
  const { token } = await botToolRelay.grant(bot.id, { bot: testState.dir })
  const hooks: { duringRead?: () => Promise<unknown> } = {}
  const automations: Automation[] = []
  const runtime = asRuntime({
    bots,
    parts: {
      host: { requireStore: () => profile },
      chatHost: { ensureStructuredAgentSessionHost: async () => {} },
      orchestration: { getOrchestrationDb: () => db, getExistingOrchestrationDb: () => db },
      chats: { chatTabPeople: () => ['owner'], chatTabPersonOf: () => 'owner' }
    },
    getExternalConversationSeam: () => null,
    listAutomations: () => automations,
    listAutomationRuns: () => [],
    showAutomation: (id: string) => automations.find((entry) => entry.id === id),
    reconcileStructuredQuestionAttention: () => {},
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
    botItems: {
      itemWrites: new BotItemWriteRevisions(),
      existingStore: async () => {
        await hooks.duringRead?.()
        return asyncItemsRemote(items)
      }
    }
  })
  const remove = (chatId: string = TASK_CHAT, botToken = token, callerSessionId: string = HOME) =>
    BOT_CHAT_DELETE_METHOD.handler(
      { chatId, botToken },
      asStub<RpcContext>({
        runtime,
        caller: { kind: 'local-cli' },
        orchestrationCaller: callerSessionId
          ? sessionCaller(`orca_session_id:${callerSessionId}`)
          : undefined
      })
    )
  return { rig, host, store, db, items, hooks, remove, token, automations, runtime }
}

it.each(['chat', 'run'])(
  'keeps a handoff read via the %s during deletion until the chat answers',
  async (route) => {
    const { host, store, db, hooks, remove } = await setupDeletion()
    await setPermission(true)
    await host.tabs.setSessionTabVisibility(TASK_CHAT, false, undefined, { background: true })
    await host.releaseIdleSession(TASK_CHAT)
    const run = db.runs.createRun({
      objective: 'Handoff',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: route === 'run' ? TASK_CHAT : HOME
    })
    let id = ''
    hooks.duringRead = async () => {
      const request = {
        fromBotId: 'asker',
        toBotId: bot.id,
        purpose: 'handoff' as const,
        depth: 1
      }
      const admitted = db.botRequests.admitBotRequest({
        ...request,
        rootKey: 'chain',
        record: JSON.stringify({
          ...request,
          fromBotName: 'Asker',
          toBotName: bot.name,
          askers: [],
          request: null,
          conversation: null,
          answersRequest: 'msg_parent'
        }),
        message: {
          from: 'orca_session_id:asker',
          to: route === 'run' ? `run:${run.id}` : `orca_session_id:${TASK_CHAT}`,
          type: 'handoff',
          subject: 'fixture',
          runId: run.id
        }
      })
      if (admitted.kind !== 'sent') {
        throw new Error('Handoff was not admitted')
      }
      id = admitted.message.id
      db.inbox.markAsReadAndDelivered([id], { kind: 'session', sessionId: TASK_CHAT })
    }
    await expect(remove()).rejects.toThrow(/inactive/)
    delete hooks.duringRead
    expect(store.deletedChats.hasSession(TASK_CHAT)).toBe(false)
    expect(db.inbox.getMessageById(id)?.read).toBe(1)
    expect(db.botRequestOutcomes.getBotRequestOutcome(id)).toBeNull()
    db.botRequestOutcomes.recordBotAnswer(id)
    expect(await remove()).toEqual({ chatId: TASK_CHAT })
  }
)

async function setupPairedAsk(type: 'question' | 'handoff') {
  const { host, store, db, hooks, remove } = await setupDeletion()
  await setPermission(true)
  await host.tabs.setSessionTabVisibility(TASK_CHAT, false, undefined, { background: true })
  await host.releaseIdleSession(TASK_CHAT)
  const pairing = { environmentId: clientEnvironmentId('device_a', 'pc'), peerFingerprint: 'fp' }
  const conversation = (localParty: string) =>
    db.peerMail.openHomePeerMailConversation({ ...pairing, localParty, localPaneKey: null })
      .conversation_id
  const payload = (senderLabel: string, kind: 'question' | 'handoff') => ({
    type: kind,
    to: 'bot:docs',
    subject: 'fixture',
    senderLabel,
    rootSession: senderLabel
  })
  const home = `orca_session_id:${HOME}`
  const other = { conversationId: conversation(home), messageId: 'msg_other' }
  recordPeerQuestionOut(db, { ...pairing, ...other, asker: home })
  queueClientItem(db, { ...other, kind: 'client_ask', payload: payload(home, 'question') })
  const asker = `orca_session_id:${TASK_CHAT}`
  const conversationId = conversation(asker)
  const messageId = `msg_${type}`
  const pending = () => db.relayAcks.listPendingFederationRelay(conversationId, 'to_worker')
  const acknowledge = () => {
    const items = pending()
    expect(items).toMatchObject([{ message_id: messageId, acked_at: null }])
    db.relayAcks.acknowledgeFederationRelay({
      dispatchId: conversationId,
      direction: 'to_worker',
      throughSequence: items[0]!.sequence
    })
  }
  hooks.duringRead = async () => {
    if (type === 'question') {
      recordPeerQuestionOut(db, { ...pairing, conversationId, messageId, asker })
    }
    queueClientItem(db, {
      conversationId,
      messageId,
      kind: 'client_ask',
      payload: payload(asker, type)
    })
    if (type === 'question') {
      acknowledge()
    }
  }
  return { store, db, hooks, remove, conversationId, messageId, pending, acknowledge }
}

describe('handoffs to a paired computer', () => {
  const rig = usePairedServerRig()

  it('protects a queued handoff and leaves it awaiting approval after acknowledgment', async () => {
    const { store, db, hooks, remove, acknowledge, messageId } = await setupPairedAsk('handoff')
    await expect(remove()).rejects.toThrow(/inactive/)
    hooks.duringRead = async () => acknowledge()
    await expect(remove()).rejects.toThrow(/inactive/)
    delete hooks.duringRead
    expect(store.deletedChats.hasSession(TASK_CHAT)).toBe(false)

    vi.spyOn(rig.server.runtime.parts.orchestration, 'getOrchestrationDb').mockReturnValue(db)
    rig.state.pairing = 'fp'
    const asks = {
      environmentId: 'env_s',
      serverName: 'fixture',
      serverKey: rig.state.pairing,
      pairing: rig.state.pairing,
      wire: { session: 'session', installationId: 'pc', name: 'Desktop' }
    }
    const pulled = z.object({ items: z.array(PeerMailItem) })
    const pull = async () => {
      const response = await rig.transport.call(asks.environmentId, 'orchestration.peerMailPull', {
        waitMs: 0,
        clientAsks: asks.wire
      })
      const { items } = pulled.parse(response.ok && response.result)
      for (const item of items) {
        await importPairedServerItem(rig.computer.runtime, rig.computer.db, asks, item)
      }
      return (await rig.cards())[0]?.waitingMessageIds
    }
    expect(await pull()).toContain(messageId)
    acknowledge()
    expect(await remove()).toEqual({ chatId: TASK_CHAT })
    expect(await pull()).toContain(messageId)
  })
})

it('keeps a delivered question until the paired computer answers', async () => {
  const { store, db, hooks, remove, conversationId, messageId, pending } =
    await setupPairedAsk('question')
  await expect(remove()).rejects.toThrow(/inactive/)
  const settle = () =>
    settlePeerQuestionsOut(db, conversationId, { replyTo: messageId, threadId: messageId })
  hooks.duringRead = async () => settle()
  await expect(remove()).rejects.toThrow(/inactive/)
  delete hooks.duringRead
  expect(store.deletedChats.hasSession(TASK_CHAT)).toBe(false)
  expect(
    db.db.prepare('SELECT awaiting FROM peer_questions_out WHERE message_id = ?').get(messageId)
  ).toEqual({ awaiting: 1 })
  expect(pending()).toEqual([])
  settle()
  expect(await remove()).toEqual({ chatId: TASK_CHAT })
})

it('only tombstones an idle side chat while its own bot still has permission', async () => {
  const { host, store, items, hooks, remove, token } = await setupDeletion()
  await expect(remove()).rejects.toThrow(/owner/)
  await setPermission(true)
  await expect(remove()).rejects.toThrow(/inactive/)
  expect(host.hasSession(TASK_CHAT)).toBe(true)
  await host.tabs.setSessionTabVisibility(TASK_CHAT, false, undefined, { background: true })
  await host.releaseIdleSession(TASK_CHAT)
  await expect(remove(TASK_CHAT, token, '')).rejects.toThrow(/owner/)
  await expect(remove(HOME, token, TASK_CHAT)).rejects.toThrow(/inactive/)
  await expect(remove(TASK_CHAT, token, TASK_CHAT)).rejects.toThrow(/inactive/)
  const other = {
    ...bot,
    id: 'other',
    folder: 'other',
    folderWorkspaceId: 'other-folder',
    name: 'Other',
    allowChatDeletion: true
  }
  profile.saveBot(other)
  const foreign = await botToolRelay.grant(other.id, { bot: join(testState.dir, 'other') })
  await expect(remove(TASK_CHAT, foreign.token)).rejects.toThrow(/inactive/)
  const open = addOpenItem(items, bot.id, TASK_CHAT)
  await expect(remove()).rejects.toThrow(/inactive/)
  items.close(open, 'done', 'Finished', { kind: 'bot', botId: bot.id, chatId: TASK_CHAT })
  hooks.duringRead = () => setPermission(false)
  await expect(remove()).rejects.toThrow(/inactive/)
  delete hooks.duringRead
  expect(bots.list()[0]?.allowChatDeletion).toBe(false)
  await expect(remove()).rejects.toThrow(/owner/)
  expect(store.getRecord(TASK_CHAT)).not.toBeNull()
  await setPermission(true)
  await botToolRelay.revoke(bot.id)
  await expect(remove()).rejects.toThrow(/owner/)
  const fresh = await botToolRelay.grant(bot.id, { bot: testState.dir })
  expect(await remove(`chat:${TASK_CHAT}`, fresh.token)).toEqual({ chatId: TASK_CHAT })
  expect(store.deletedChats.hasSession(TASK_CHAT)).toBe(true)
  expect(store.deletedChats.hasSession(HOME)).toBe(false)
})

it.each(['new chat', 'removed'])(
  'deletes a finished automation run by its listed ID without a sidebar tab (%s)',
  async (schedule) => {
    const { host, store, db, items, remove, automations, runtime } = await setupDeletion()
    await setPermission(true)
    db.botConversationActsFor.recordBotConversationActsFor(TASK_CHAT, {
      actsFor: [...OWNER_ACTS_FOR],
      automationId: 'hourly'
    })
    await host.tabs.setSessionTabVisibility(TASK_CHAT, false, undefined, { background: true })
    await host.releaseIdleSession(TASK_CHAT)
    expect(host.tabs.isSessionTabVisible(TASK_CHAT)).toBe(false)
    expect(host.hasSession(TASK_CHAT)).toBe(false)
    const listed = await readBotChats(runtime, bot, HOME, true)
    const chatId = listed.find((chat) => !chat.home)?.id
    expect(chatId).toBe(TASK_CHAT)

    const open = addOpenItem(items, bot.id, TASK_CHAT)
    await expect(remove(chatId)).rejects.toThrow(/inactive/)
    items.close(open, 'done', 'Finished', { kind: 'bot', botId: bot.id, chatId: TASK_CHAT })

    const returning = makeAuto('hourly', bot.id, TASK_CHAT, true)
    automations.push(returning)
    await expect(remove(chatId)).rejects.toThrow(/inactive/)
    expect(store.deletedChats.hasSession(TASK_CHAT)).toBe(false)

    if (schedule === 'removed') {
      automations.pop()
    } else {
      automations[0] = { ...returning, bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' } }
    }
    expect(await remove(chatId)).toEqual({ chatId: TASK_CHAT })
    expect(store.deletedChats.hasSession(TASK_CHAT)).toBe(true)
    expect((await readBotChats(runtime, bot, HOME, true)).map((chat) => chat.id)).toEqual([HOME])
  }
)

it.each(['waiting', 'returned', 'unreadable'])(
  'preserves an idle tabless chat when its queue is %s',
  async (state) => {
    const { rig, host, store, remove } = await setupDeletion()
    await setPermission(true)
    const { identity } = rig.journal()
    const database = host.deps.journalDatabase
    await host.tabs.setSessionTabVisibility(TASK_CHAT, false, undefined, { background: true })
    await host.releaseIdleSession(TASK_CHAT)
    expect(host.hasSession(TASK_CHAT)).toBe(false)
    expect(host.tabs.isSessionTabVisible(TASK_CHAT)).toBe(false)

    const body = {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: 'fixture' }]
    }
    if (state !== 'unreadable') {
      const journal = await SqlAgentSessionJournal.open({ database, identity })
      try {
        await journal.queuedMessages.insert({ messageId: 'draft', body, deliveryMode: 'queue' })
        if (state === 'returned') {
          await journal.queuedMessages.returnStopped(['draft'])
        }
      } finally {
        await journal.close()
      }
    }
    const reads = journalSqlReads(database.readers, TASK_CHAT)
    const queue = () => reads.queue({ kind: 'list', facts: { reopenFloor: null } })
    const expected = {
      kind: 'list',
      cards: state === 'unreadable' ? [] : [{ messageId: 'draft', state, body }]
    }
    expect(await queue()).toMatchObject(expected)
    const point = database.readers.point.bind(database.readers)
    const reader =
      state === 'unreadable'
        ? vi.spyOn(database.readers, 'point').mockImplementation((request, options) => {
            if (request.sessionId === TASK_CHAT && request.operation.kind === 'queue') {
              return Promise.reject(new Error('queue unavailable'))
            }
            return point(request, options)
          })
        : undefined
    try {
      await expect(remove()).rejects.toThrow(/inactive/)
    } finally {
      reader?.mockRestore()
    }
    expect(store.deletedChats.hasSession(TASK_CHAT)).toBe(false)
    expect(store.getRecord(TASK_CHAT)).not.toBeNull()
    expect(await queue()).toMatchObject(expected)
  }
)
