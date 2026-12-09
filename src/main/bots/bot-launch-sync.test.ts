import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { AgentSessionStatusSummary } from '../../shared/agent-session/agent-session-wire'
import { formatOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { applyBotUpdates, type BotHostUpdates } from '../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { conversationRecordReader } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { updateBot } from '../runtime/rpc/methods/bots-update'
import type { RpcContext } from '../runtime/rpc/core'
import { makeTestBot } from './bot.test-fixture'
import { openEmptyBotChat, type BotChatTreeHost } from './bot-chat-tree-host'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  hostTestAttachParams,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'

let rig: QueuedMessageTestRig | undefined
let tempDir: string | undefined
let db: OrchestrationDb | undefined

function openDb(): OrchestrationDb {
  tempDir ??= mkdtempSync(join(tmpdir(), 'orca-bot-launch-sync-'))
  db ??= new OrchestrationDb(join(tempDir, 'orchestration.db'))
  return db
}

afterEach(async () => {
  vi.restoreAllMocks()
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  db?.close()
  db = undefined
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true })
    tempDir = undefined
  }
})

async function setupBotHome(
  id: string,
  sessionId: string,
  launch: Bot['launch'],
  options?: Record<string, string>
) {
  const bot = makeTestBot({
    id,
    agent: 'claude',
    folderWorkspaceId: `home-${id}`,
    chatSessionId: sessionId,
    launch
  })
  const homeWs = folderWorkspaceKey(bot.folderWorkspaceId)
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    sessionId,
    restartable: true,
    location: { ...HOST_TEST_LOCATION, workspaceId: homeWs, workspaceKind: 'folder' },
    ...(options ? { attach: { options } } : {})
  })
  rig = current
  let saved = bot
  const orchestration = openDb()
  setStructuredAgentSessionHost(current.host)
  const runtime = {
    bots: {
      list: () => [saved],
      update: async (
        _botId: string,
        edit: ((cur: Bot) => BotHostUpdates | null) | BotHostUpdates
      ) => {
        const updates = typeof edit === 'function' ? edit(saved) : edit
        if (updates) {
          saved = { ...applyBotUpdates(saved, updates), updatedAt: saved.updatedAt + 1 }
        }
        return saved
      }
    },
    ensureStructuredAgentSessionHost: async () => undefined,
    getOrchestrationDb: () => orchestration,
    listAutomationsForScope: () => ({ automations: [] }),
    listAutomationRunsByAutomation: () => new Map(),
    requireStore: () => ({ getSettings: () => ({}) })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RpcContext subset exercised by updateBot.
  return { bot, homeWs, current, db: orchestration, context: { runtime } as unknown as RpcContext }
}

async function seedSession(
  current: QueuedMessageTestRig,
  mode: 'attach' | 'create',
  sessionId: string,
  workspaceId: string,
  options: Record<string, string>,
  provider: 'claude' | 'codex' = 'claude'
) {
  const isClaude = provider === 'claude'
  const params = hostTestAttachParams(null, {
    envelope: {
      sessionId,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    agent: provider,
    provider,
    providerHandle:
      mode === 'create'
        ? undefined
        : isClaude
          ? { kind: 'claude', sessionId: `p-${sessionId}`, leafUuid: null }
          : { kind: 'codex', threadId: `p-${sessionId}` },
    accountHome: isClaude
      ? { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' }
      : { variable: 'CODEX_HOME', path: '/private-fixture/codex' },
    location: { ...HOST_TEST_LOCATION, workspaceId, workspaceKind: 'folder' },
    options
  })
  expect(
    await (mode === 'attach' ? current.host.attach : current.host.create)(QUEUED_RIG_CALLER, params)
  ).toMatchObject({ ok: true })
}

async function sendAndWait(
  current: QueuedMessageTestRig,
  text: string,
  opts?: Parameters<QueuedMessageTestRig['send']>[2]
) {
  const idx = current.dispatch.mock.calls.length
  expect(await current.send(text, undefined, opts).result).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls.length).toBeGreaterThan(idx))
  return current.dispatch.mock.calls[idx]![0]
}

async function sendAndSettle(
  current: QueuedMessageTestRig,
  text: string,
  turnId: string,
  opts?: Parameters<QueuedMessageTestRig['send']>[2]
) {
  const dispatched = await sendAndWait(current, text, opts)
  await current.settleAccepted(dispatched.clientMessageId, turnId)
}

describe('bot launch settings apply on the next turn', () => {
  it('updates idle warm and at-rest home chats, publishes status, and skips other scopes and workers', async () => {
    const workerId = testOrcaSessionId('bot-home-worker')
    const {
      bot,
      homeWs,
      current,
      db: orchestration,
      context
    } = await setupBotHome(
      'bot-1',
      'home-chat',
      { model: 'claude-sonnet-4-6', options: { effort: 'medium' } },
      { model: 'claude-sonnet-4-6', effort: 'medium', interactionMode: 'plan' }
    )
    const sonnet = { model: 'claude-sonnet-4-6', effort: 'medium' }
    await seedSession(current, 'attach', 'other-ws', 'folder:unrelated', sonnet)
    await seedSession(current, 'attach', 'other-provider', homeWs, { model: 'gpt-5.4' }, 'codex')
    await seedSession(current, 'attach', 'bot-group-member-room1-bot1', homeWs, sonnet)
    await seedSession(current, 'attach', workerId, homeWs, { model: 'claude-haiku-4-5' })
    await seedSession(current, 'create', 'at-rest-chat', homeWs, sonnet)
    await current.host.close('at-rest-chat', 'evict')

    const dispatch = orchestration.createDispatchContext({
      taskId: orchestration.createTask({ runId: 'run_legacy_local', spec: 'worker' }).id,
      assigneeHandle: formatOrcaSessionAddress(workerId),
      creator: { kind: 'session', orcaSessionId: testOrcaSessionId('bot-home-creator') },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    orchestration.db
      .prepare('UPDATE dispatch_contexts SET assignee_orca_session_id = ? WHERE id = ?')
      .run(workerId, dispatch.id)

    await sendAndSettle(current, 'turn 1', 'turn-1', { internal: true })
    const opensBefore = current.starts.mock.calls.length
    const statuses: AgentSessionStatusSummary[] = []
    const unsub = current.host.subscribeStatus({
      id: 'test-sub',
      emit: (e) => {
        if (e.type === 'status' && e.session.sessionId === 'home-chat') {
          statuses.push(e.session)
        }
      }
    })

    const next = { model: 'claude-opus-4-6', effort: 'high' }
    await updateBot(
      { botId: bot.id, updates: { launch: { model: next.model, options: { effort: 'high' } } } },
      context
    )

    expect(current.store.getRecord('home-chat')?.options).toEqual({
      ...next,
      interactionMode: 'plan'
    })
    expect(current.host.hasSession('at-rest-chat')).toBe(false)
    expect(current.store.getRecord('at-rest-chat')?.options).toEqual(next)
    await eventually(() =>
      expect(statuses.some((s) => s.model === next.model && s.effort === 'high')).toBe(true)
    )
    unsub()

    expect(current.store.getRecord('other-ws')?.options).toEqual(sonnet)
    expect(current.store.getRecord('other-provider')?.options).toEqual({ model: 'gpt-5.4' })
    expect(current.store.getRecord('bot-group-member-room1-bot1')?.options).toEqual(sonnet)
    expect(current.store.getRecord(workerId)?.options).toEqual({ model: 'claude-haiku-4-5' })

    const turn2 = await sendAndWait(current, 'turn 2', { internal: true })
    expect(turn2.executionOptions).toMatchObject({ ...next, interactionMode: 'plan' })
    expect(current.starts.mock.calls.length).toBe(opensBefore)
  })

  it('keeps an effort-only edit warm with ran-filled model and handles Claude Fast-off in-place', async () => {
    const { bot, current, context } = await setupBotHome(
      'bot-2',
      'effort-only-home',
      { options: { fastMode: 'true' } },
      { model: 'claude-sonnet-4-6', fastMode: 'true' }
    )
    await sendAndSettle(current, 'turn 1', 'turn-1', { internal: true })
    const opensBefore = current.starts.mock.calls.length

    await updateBot(
      { botId: bot.id, updates: { launch: { options: { effort: 'high' } } } },
      context
    )
    expect(current.store.getRecord('effort-only-home')?.options).toEqual({
      model: 'claude-sonnet-4-6',
      effort: 'high'
    })

    const turn2 = await sendAndWait(current, 'turn 2', { internal: true })
    expect(current.starts.mock.calls.length).toBe(opensBefore)
    expect(turn2.executionOptions).toMatchObject({
      model: 'claude-sonnet-4-6',
      effort: 'high',
      fastMode: 'false'
    })
  })

  it('preserves in-flight turns and prevents pre-clear queued messages from reverting cleared defaults', async () => {
    const { bot, current, context } = await setupBotHome(
      'bot-3',
      'busy-home',
      { model: 'claude-sonnet-4-6', options: { effort: 'high' } },
      { model: 'claude-sonnet-4-6', effort: 'high' }
    )
    const turn1 = await sendAndWait(current, 'in-flight', { internal: true })
    expect(
      await current.send('queued-before-clear', 'queue-if-active', { internal: true }).result
    ).toMatchObject({ ok: true })
    const opensBefore = current.starts.mock.calls.length

    await updateBot({ botId: bot.id, updates: { launch: null } }, context)
    expect(current.host.agentRunning('busy-home')).toBe(true)
    expect(current.store.getRecord('busy-home')?.options).toEqual({})

    await current.settleAccepted(turn1.clientMessageId, 'turn-1')
    await eventually(() => expect(current.dispatch.mock.calls.length).toBeGreaterThanOrEqual(2))
    await current.settleAccepted(current.dispatch.mock.calls[1]![0].clientMessageId, 'turn-2')
    expect(current.store.getRecord('busy-home')?.options).toEqual({})

    const turn3 = await sendAndWait(current, 'fresh-after-clear', { internal: true })
    expect(current.starts.mock.calls.length).toBeGreaterThan(opensBefore + 1)
    expect(turn3.executionOptions?.model).toBeUndefined()
    expect(turn3.executionOptions?.effort).toBeUndefined()
  })

  it('gates openEmptyBotChat on matching launch options', async () => {
    const {
      bot,
      homeWs,
      current,
      db: orchestration
    } = await setupBotHome('bot-4', 'home-existing', {
      model: 'claude-sonnet-4-6',
      options: { effort: 'medium' }
    })
    await seedSession(current, 'create', 'empty-chat', homeWs, {
      model: 'claude-sonnet-4-6',
      effort: 'medium'
    })
    const treeHost: BotChatTreeHost = {
      bots: () => [bot],
      externalConversations: () => [],
      chatTabs: async () => [{ sessionId: 'empty-chat', title: '' }],
      statusRows: () => [],
      automations: () => [],
      automationRuns: () => new Map(),
      recordedWorkers: async () => [],
      sessionRecords: async () => conversationRecordReader(current.store),
      db: () => orchestration,
      dispatchWorkers: async () => [],
      backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null }
    }
    const check = (launch: Bot['launch']) => openEmptyBotChat(treeHost, { ...bot, launch })
    const m = 'claude-sonnet-4-6'
    expect(await check(bot.launch)).toBe('empty-chat')
    expect(await check({ model: 'claude-opus-4-6', options: { effort: 'medium' } })).toBeNull()
    expect(await check({ model: m, options: { effort: 'high' } })).toBeNull()
    expect(await check(undefined)).toBeNull()
    expect(await check({ model: m, options: { effort: 'medium', fastMode: 'false' } })).toBe(
      'empty-chat'
    )
    expect(await check({ model: m, options: { effort: 'medium', fastMode: 'true' } })).toBeNull()
  })

  it('leaves ordinary chats carrying per-send options warm and records their ran options', async () => {
    rig = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: 'ordinary-chat',
      restartable: true,
      attach: { options: {} }
    })
    const opensBefore = rig.starts.mock.calls.length
    for (let i = 1; i <= 3; i += 1) {
      await sendAndSettle(rig, `turn ${i}`, `t-${i}`, {
        carried: { model: 'claude-opus-4-6', effort: 'high' }
      })
    }
    expect(rig.starts.mock.calls.length).toBe(opensBefore)
    expect(rig.store.getRecord('ordinary-chat')?.options).toMatchObject({
      model: 'claude-opus-4-6',
      effort: 'high'
    })
  })
})
