import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { formatOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import * as ps from '../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { structuredAgentSessionStatusBlock } from '../../shared/agent-session/view/structured-agent-session-status-block'
import { nativeChatNoticeLook } from '../../shared/native-chat/transcript/notices/native-chat-notice'
import { applyBotUpdates, type BotHostUpdates } from '../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { StructuredAgentRegistry } from '../native-chat/agent-session-wire/providers/structured-agent-registry'
import { claudeAndCodexDeclared } from '../native-chat/agent-session-wire/providers/testing/structured-agent-session-adapter-router.test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { runWithActiveRpcCaller } from '../runtime/rpc/callers/active-call'
import * as rpcId from '../runtime/rpc/callers/rpc-caller-identity'
import * as botAgentChoicesModule from '../runtime/rpc/methods/bots-agent-choices'
import { updateBot } from '../runtime/rpc/methods/bots-update'
import type { RpcContext } from '../runtime/rpc/core'
import { BotGroupStore } from './bot-group-store'
import { createBotProviderSwitchWiring } from './bot-provider-switch-sync'
import { makeTestBot } from './bot.test-fixture'
import { keepSessionPicksOnBot } from './bot-session-option-picks'
import { botLaunchOptionsMatch } from './bot-start-options'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  hostTestAttachParams,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'

const efforts = (...values: string[]) => values.map((value) => ({ value, label: value }))

const TEST_CATALOGS = {
  claude: {
    origin: 'probe' as const,
    fetchedAt: 1,
    fastModeSupport: { supported: true },
    models: [
      {
        id: 'claude-sonnet-4-6',
        label: 'Sonnet 4.6',
        isDefault: true,
        efforts: efforts('low', 'medium', 'high'),
        supportsFastMode: false
      },
      {
        id: 'claude-opus-4-6',
        label: 'Opus 4.6',
        isDefault: false,
        efforts: efforts('medium', 'high'),
        supportsFastMode: true
      },
      { id: 'claude-haiku-4-5', label: 'Haiku 4.5', isDefault: false, efforts: [] }
    ]
  },
  antigravity: {
    origin: 'probe' as const,
    fetchedAt: 1,
    models: [
      { id: 'gemini-4-neon', label: 'Neon', isDefault: true, efforts: efforts('medium', 'high') }
    ]
  },
  codex: {
    origin: 'probe' as const,
    fetchedAt: 1,
    models: [{ id: 'gpt-5.4', label: 'GPT-5.4 Saved', isDefault: true, efforts: [] }]
  }
}

describe('bot launch settings apply on the next turn', () => {
  it('propagates updates to warm and batched at-rest home chats, skips non-eligible chats, and preserves in-flight clears', async () => {
    const m = 'claude-sonnet-4-6'
    const sonnet = { model: m, effort: 'medium' }
    const workerId = testOrcaSessionId('bot-home-worker')
    let saved = makeTestBot({
      id: 'bot-1',
      agent: 'claude',
      folderWorkspaceId: 'home-bot-1',
      chatSessionId: 'home-chat',
      launch: { model: m, options: { effort: 'medium', fastMode: 'true' } }
    })
    const ws = folderWorkspaceKey(saved.folderWorkspaceId)
    const loc = { ...HOST_TEST_LOCATION, workspaceId: ws, workspaceKind: 'folder' as const }
    const cur = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: 'home-chat',
      restartable: true,
      location: loc,
      attach: { options: { ...sonnet, fastMode: 'true', interactionMode: 'plan' } }
    })
    const db = new OrchestrationDb(':memory:')
    try {
      const listAuto = vi.fn(() => ({ automations: [] }))
      setStructuredAgentSessionHost(cur.host)
      const editBot = async (
        _id: string,
        edit: BotHostUpdates | ((c: Bot) => BotHostUpdates | null)
      ) => {
        const u = typeof edit === 'function' ? edit(saved) : edit
        expect(u && 'setupEdit' in u).toBeFalsy()
        saved = u ? { ...applyBotUpdates(saved, u), updatedAt: saved.updatedAt + 1 } : saved
        return saved
      }
      const runtime = {
        bots: { list: () => [saved], update: editBot },
        ensureStructuredAgentSessionHost: async () => undefined,
        structuredAgentModelCatalog: async () => ({
          read: async ({ agent }: { agent: string }) =>
            agent === 'claude' ? TEST_CATALOGS.claude : { origin: 'unknown' as const }
        }),
        getOrchestrationDb: () => db,
        listAutomationsForScope: listAuto,
        listAutomationRunsByAutomation: () => new Map(),
        requireStore: () => ({ getSettings: () => ({}) })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RpcContext subset exercised by updateBot.
      const ctx = { runtime } as unknown as RpcContext
      const save = (launch: Bot['launch'] | null) =>
        updateBot({ botId: saved.id, updates: { launch } }, ctx)
      const seed = async (
        sid: string,
        options: Record<string, string>,
        locWs = ws,
        codex = false
      ) => {
        const prov = codex ? 'codex' : 'claude'
        const p = hostTestAttachParams(null, {
          agent: prov,
          provider: prov,
          accountHome: { variable: codex ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR', path: `/f/${prov}` },
          location: { ...loc, workspaceId: locWs },
          options
        })
        delete p.providerHandle
        Object.assign(p.envelope, { sessionId: sid, clientOperationId: hostTestOperationId() })
        expect(await cur.host.create(QUEUED_RIG_CALLER, p)).toMatchObject({ ok: true })
      }
      const send = async (text: string, settle?: string, carried?: Record<string, string>) => {
        const idx = cur.dispatch.mock.calls.length
        const res = await cur.send(text, undefined, carried ? { carried } : { internal: true })
          .result
        expect(res).toMatchObject({ ok: true })
        await eventually(() => expect(cur.dispatch.mock.calls.length).toBeGreaterThan(idx))
        const d = cur.dispatch.mock.calls[idx]![0]
        if (settle) {
          await cur.settleAccepted(d.clientMessageId, settle)
        }
        return d
      }
      const rec = (id: string) => cur.store.getRecord(id)?.options
      await send('t1', 't-1')
      const opens = cur.starts.mock.calls.length
      await save({ model: m, options: { effort: 'high' } })
      expect(listAuto).not.toHaveBeenCalled()
      expect(cur.store.getRecord('home-chat')?.pendingModelChange).toBeUndefined()
      expect(rec('home-chat')).toEqual({ model: m, effort: 'high', interactionMode: 'plan' })
      const t2 = await send('t2')
      expect(cur.starts.mock.calls.length).toBe(opens)
      expect(t2.executionOptions).toMatchObject({ model: m, effort: 'high', fastMode: 'false' })
      await cur.settleAccepted(t2.clientMessageId, 't-2')
      await seed('other-ws', sonnet, 'folder:unrelated')
      await seed('other-provider', { model: 'gpt-5.4' }, undefined, true)
      await seed('bot-group-member-room1-bot1', sonnet)
      await seed(workerId, { model: 'claude-haiku-4-5' })
      for (const id of ['at-rest-1', 'at-rest-2']) {
        await seed(id, sonnet)
        await cur.host.close(id, 'evict')
      }
      db.createDispatchContext({
        taskId: db.createTask({ runId: 'run_legacy_local', spec: 'worker' }).id,
        assigneeHandle: formatOrcaSessionAddress(workerId),
        creator: { kind: 'session', orcaSessionId: testOrcaSessionId('bot-home-creator') },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
      const listSpy = vi.spyOn(cur.store, 'listRecords')
      const batchSpy = vi.spyOn(cur.store, 'replaceAtRestOptions')
      const seen: string[] = []
      const unsub = cur.host.subscribeStatus({
        id: 'sub',
        emit: (e) => {
          if (e.type === 'status' && e.session.sessionId === 'home-chat') {
            seen.push(`${e.session.model}:${e.session.effort}`)
          }
        }
      })
      const next = { model: 'claude-opus-4-6', effort: 'high' }
      await save({ model: next.model, options: { effort: 'high' } })
      expect([listSpy.mock.calls.length, batchSpy.mock.calls.length]).toEqual([0, 1])
      expect(rec('home-chat')).toEqual({ ...next, interactionMode: 'plan' })
      expect([rec('at-rest-1'), rec('at-rest-2')]).toEqual([next, next])
      expect([
        cur.store.getRecord('at-rest-1')?.pendingModelChange,
        cur.host.hasSession('at-rest-1')
      ]).toMatchObject([{ fromModel: m, toModel: next.model }, false])
      expect([rec('other-ws'), rec('bot-group-member-room1-bot1')]).toEqual([sonnet, sonnet])
      expect(rec('other-provider')).toEqual({ model: 'gpt-5.4' })
      expect(rec(workerId)).toEqual({ model: 'claude-haiku-4-5' })
      await eventually(() => expect(seen).toContain('claude-opus-4-6:high'))
      unsub()
      const t3 = await send('t3')
      expect(cur.starts.mock.calls.length).toBe(opens)
      expect(t3.executionOptions).toMatchObject({ ...next, interactionMode: 'plan' })
      const q = await cur.send('queued', 'queue-if-active', { internal: true }).result
      expect(q).toMatchObject({ ok: true })
      await save(null)
      expect(cur.host.agentRunning('home-chat')).toBe(true)
      expect(rec('home-chat')).toEqual({ interactionMode: 'plan' })
      await cur.settleAccepted(t3.clientMessageId, 't-3')
      await eventually(() => expect(cur.dispatch.mock.calls.length).toBeGreaterThanOrEqual(4))
      await cur.settleAccepted(cur.dispatch.mock.calls[3]![0].clientMessageId, 't-4')
      expect(rec('home-chat')).toEqual({ interactionMode: 'plan' })
      const t5 = await send('fresh')
      expect(cur.starts.mock.calls.length).toBeGreaterThan(opens)
      expect(t5.executionOptions?.model ?? t5.executionOptions?.effort).toBeUndefined()
      await cur.settleAccepted(t5.clientMessageId, 't-5')
      const opensAfter = cur.starts.mock.calls.length
      await send('t6', 't-6', { model: m, effort: 'high' })
      await send('t7', 't-7', { model: m, effort: 'high' })
      expect(cur.starts.mock.calls.length).toBe(opensAfter)
      expect(rec('home-chat')).toMatchObject({ model: m, effort: 'high' })
      expect(botLaunchOptionsMatch('claude', sonnet, { ...sonnet, fastMode: 'false' })).toBe(true)
      expect(botLaunchOptionsMatch('claude', sonnet, { model: 'claude-opus-4-6' })).toBe(false)
      expect(botLaunchOptionsMatch('claude', sonnet, {})).toBe(false)
    } finally {
      vi.restoreAllMocks()
      setStructuredAgentSessionHost(null)
      await cur.dispose()
      db.close()
    }
  })

  it('moves every group seat the room did not pick for, field by field, and keeps room picks', async () => {
    const [sonnet, opus, haiku] = ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5']
    const older = 'claude-opus-4-5'
    const start = { model: sonnet, effort: 'medium' }
    let saved = makeTestBot({
      id: 'bot-seats',
      agent: 'claude',
      folderWorkspaceId: 'home-bot-seats',
      launch: { model: sonnet, options: { effort: 'medium' } }
    })
    const [room, thread, stale, ownModel, ownEffort, former] = [
      'room',
      'thread',
      'stale',
      'own-model',
      'own-effort',
      'former'
    ].map((name) => `bot-group-member-${name}`)
    const location = {
      ...HOST_TEST_LOCATION,
      workspaceId: folderWorkspaceKey(saved.folderWorkspaceId),
      workspaceKind: 'folder' as const
    }
    const cur = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: room,
      restartable: true,
      location,
      attach: { options: start }
    })
    const db = new OrchestrationDb(':memory:')
    try {
      setStructuredAgentSessionHost(cur.host)
      const seed = async (sessionId: string, options?: Record<string, string>) => {
        const params = hostTestAttachParams(null, {
          agent: 'claude',
          provider: 'claude',
          accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/f/claude' },
          location,
          options
        })
        delete params.providerHandle
        Object.assign(params.envelope, { sessionId, clientOperationId: hostTestOperationId() })
        expect(await cur.host.create(QUEUED_RIG_CALLER, params)).toMatchObject({ ok: true })
        await cur.host.close(sessionId, 'evict')
      }
      for (const id of [thread, ownModel, ownEffort, former]) {
        await seed(id, start)
      }
      // Left behind by an earlier build, which never carried the bot's edits into its seats.
      await seed(stale, { model: older, effort: 'low' })
      const member = (sessionId: string) => ({ botId: saved.id, sessionId })
      new BotGroupStore(db).put({
        id: 'group',
        name: 'Review',
        hostId: 'local',
        revision: 1,
        folder: 'review',
        folderWorkspaceId: 'home-group',
        createdAt: 1,
        replyMode: { kind: 'all' },
        members: [member(room)],
        formerSessionIds: [former],
        threads: [thread, stale, ownModel, ownEffort].map((id) => ({
          id: `bot-group-thread-${id}`,
          createdAt: 2,
          members: [member(id)]
        }))
      })
      const runtime = {
        bots: {
          enabled: () => true,
          list: () => [saved],
          update: async (
            _id: string,
            edit: BotHostUpdates | ((c: Bot) => BotHostUpdates | null)
          ) => {
            const u = typeof edit === 'function' ? edit(saved) : edit
            return (saved = u ? { ...applyBotUpdates(saved, u), updatedAt: 2 } : saved)
          }
        },
        ensureStructuredAgentSessionHost: async () => undefined,
        structuredAgentModelCatalog: async () => ({ read: async () => TEST_CATALOGS.claude }),
        getOrchestrationDb: () => db,
        getExistingOrchestrationDbForReceipts: () => db,
        listAutomationsForScope: () => ({ automations: [] }),
        listAutomationRunsByAutomation: () => new Map(),
        requireStore: () => ({ getSettings: () => ({}) })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RpcContext subset exercised by updateBot and keepSessionPicksOnBot.
      const ctx = { runtime } as unknown as RpcContext
      const save = (launch: Bot['launch'] | null) =>
        updateBot({ botId: saved.id, updates: { launch } }, ctx)
      // As the composer does: the chat's own option first, then the remembered pick.
      const pick = async (sessionId: string, key: 'model' | 'effort', value: string) => {
        const operationId = hostTestOperationId()
        const envelope = {
          ...cur.envelope({ key, value }, 'agentSession.setOption', operationId, sessionId),
          expectedRuntimeFence: cur.store.getConversation(sessionId)!.currentFence
        }
        const args = { envelope, key, value }
        expect(await cur.host.mutations.setOption(QUEUED_RIG_CALLER, args)).toMatchObject({
          ok: true
        })
        const modelId = cur.store.getRecord(sessionId)?.options?.model ?? value
        const picks = [{ modelId, optionId: key, value }]
        await keepSessionPicksOnBot(ctx.runtime, {
          type: 'apply-picks',
          agent: 'claude',
          sessionId,
          picks
        })
      }
      const options = (id: string) => cur.store.getRecord(id)?.options
      const all = () => [room, thread, ownModel, ownEffort].map(options)

      await pick(ownModel, 'model', older)
      await pick(ownEffort, 'effort', 'low')
      expect(saved.launch).toEqual({ model: sonnet, options: { effort: 'medium' } })
      const ownLow = { model: sonnet, effort: 'low' }
      expect(all()).toEqual([start, start, { model: older, effort: 'medium' }, ownLow])

      await save({ model: sonnet, options: { effort: 'high' } })
      const high = { model: sonnet, effort: 'high' }
      expect(all()).toEqual([high, high, { model: older, effort: 'high' }, ownLow])

      expect(options(stale)).toEqual(high)

      const running = await cur.workingSend()
      const next = { model: opus, effort: 'high' }
      await save({ model: opus, options: { effort: 'high' } })
      const lowNext = { model: opus, effort: 'low' }
      expect(all()).toEqual([next, next, { model: older, effort: 'high' }, lowNext])
      expect(options(former)).toEqual(start)
      expect(cur.host.agentRunning(room)).toBe(true)
      await cur.settleAccepted(running, 't-1')

      await cur.crashRestartHostFromDisk()
      setStructuredAgentSessionHost(cur.host)
      const nextPost = await cur.workingSend()
      expect(cur.dispatch.mock.calls.at(-1)![0].executionOptions).toMatchObject(next)
      expect(options(ownModel)).toEqual({ model: older, effort: 'high' })
      await cur.settleAccepted(nextPost, 't-2')

      // Back on the agent's default, a seat's saved model is only what that default ran.
      await save(null)
      expect([options(thread), options(ownModel)?.model]).toEqual([{}, older])
      await pick(thread, 'model', haiku)
      await save({ model: sonnet })
      expect([options(room)?.model, options(thread)?.model]).toEqual([sonnet, haiku])

      // A pick in the bot's own chat becomes its saved model, so the seats still on it follow.
      await seed('side-chat', { model: sonnet })
      await pick('side-chat', 'model', opus)
      expect(saved.launch?.model).toBe(opus)
      expect([options(room)?.model, options(thread)?.model]).toEqual([opus, haiku])

      // Once an edit replaces a pick, the same model run as the agent's default is not that pick.
      await save({ model: haiku })
      await save(null)
      expect(options(thread)).toEqual({})
      const fence = cur.store.getConversation(thread)!.currentFence
      const ran = { sessionId: thread, fence, model: haiku, options: {}, models: undefined, now: 3 }
      await cur.store.updateRecord(thread, { kind: 'ran-options', args: ran })
      await save({ model: sonnet })
      expect(options(thread)?.model).toBe(sonnet)
    } finally {
      vi.restoreAllMocks()
      setStructuredAgentSessionHost(null)
      await cur.dispose()
      db.close()
    }
  })

  it('resolves setupEdit atomically and clears stale home options after an A (pinned) -> B -> A (default) round-trip', async () => {
    const sonnet = 'claude-sonnet-4-6'
    const opus = 'claude-opus-4-6'
    let saved = makeTestBot({
      id: 'bot-setup-edit',
      agent: 'claude',
      folderWorkspaceId: 'home-bot-setup-edit',
      chatSessionId: 'home-chat-se',
      launch: { model: opus, options: { effort: 'high', fastMode: 'true' } }
    })
    const ws = folderWorkspaceKey(saved.folderWorkspaceId)
    const loc = { ...HOST_TEST_LOCATION, workspaceId: ws, workspaceKind: 'folder' as const }
    const cur = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: 'home-chat-se',
      restartable: true,
      location: loc,
      attach: { options: { model: opus, effort: 'high', fastMode: 'true' } }
    })
    const db = new OrchestrationDb(':memory:')
    try {
      setStructuredAgentSessionHost(cur.host)
      vi.spyOn(botAgentChoicesModule, 'hostBotAgentChoices').mockResolvedValue({
        agents: ['claude', 'antigravity'],
        defaultAgent: 'claude',
        newChatAgents: [{ agent: 'claude' }, { agent: 'antigravity' }],
        unavailable: {}
      })
      const editBot = async (
        _id: string,
        edit: BotHostUpdates | ((c: Bot) => BotHostUpdates | null)
      ) => {
        const u = typeof edit === 'function' ? edit(saved) : edit
        expect(u && 'setupEdit' in u).toBeFalsy()
        saved = u ? { ...applyBotUpdates(saved, u), updatedAt: saved.updatedAt + 1 } : saved
        return saved
      }
      const runtime = {
        bots: { list: () => [saved], update: editBot },
        ensureStructuredAgentSessionHost: async () => undefined,
        structuredAgentModelCatalog: async () => ({
          read: async ({ agent }: { agent: string }) =>
            agent === 'claude' || agent === 'antigravity'
              ? TEST_CATALOGS[agent]
              : { origin: 'unknown' as const }
        }),
        getOrchestrationDb: () => db,
        listAutomationsForScope: () => ({ automations: [] }),
        listAutomationRunsByAutomation: () => new Map(),
        requireStore: () => ({ getSettings: () => ({}) })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RpcContext subset exercised by updateBot.
      const ctx = { runtime } as unknown as RpcContext

      // Same-agent model change keeps compatible effort and drops unsupported fastMode.
      await updateBot({ botId: saved.id, updates: { setupEdit: { model: sonnet } } }, ctx)
      expect('setupEdit' in saved).toBe(false)
      expect(saved.launch).toEqual({ model: sonnet, options: { effort: 'high' } })
      expect(cur.store.getRecord('home-chat-se')?.options).toEqual({
        model: sonnet,
        effort: 'high'
      })

      // `--effort default` clears effort alone, keeping pinned model.
      await updateBot({ botId: saved.id, updates: { setupEdit: { effort: null } } }, ctx)
      expect(saved.launch).toEqual({ model: sonnet })

      // `--model default --effort medium` clears model and applies explicit effort.
      await updateBot(
        { botId: saved.id, updates: { setupEdit: { model: null, effort: 'medium' } } },
        ctx
      )
      expect(saved.launch).toEqual({ options: { effort: 'medium' } })

      // Pin claude model again, then switch Claude -> Antigravity -> Claude (default) round-trip.
      await updateBot(
        { botId: saved.id, updates: { setupEdit: { model: sonnet, effort: 'high' } } },
        ctx
      )
      expect(cur.store.getRecord('home-chat-se')?.options).toEqual({
        model: sonnet,
        effort: 'high'
      })

      await updateBot({ botId: saved.id, updates: { setupEdit: { agent: 'antigravity' } } }, ctx)
      expect(saved.agent).toBe('antigravity')
      expect(saved.launch).toBeUndefined()

      await updateBot({ botId: saved.id, updates: { setupEdit: { agent: 'claude' } } }, ctx)
      expect(saved.agent).toBe('claude')
      expect(saved.launch).toBeUndefined()
      expect(cur.store.getRecord('home-chat-se')?.options).toEqual({})
    } finally {
      vi.restoreAllMocks()
      setStructuredAgentSessionHost(null)
      await cur.dispose()
      db.close()
    }
  })

  it('stages bots.update on owner Home Chat, tracks same-agent model switches, preserves #64993 & composer picks, handles revert, Cancel, and prequeued mail', async () => {
    let clock = 1_800_000_000_000
    const [sonnet, opus, haiku] = ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5']
    const [sn, op] = [{ model: sonnet }, { model: opus }]
    const sid = 'owner-home'
    const [dsk, cli] = [rpcId.DESKTOP_RPC_CALLER, rpcId.LOCAL_CLI_RPC_CALLER]
    const b0 = { id: 'bot-s', agent: 'claude' as const, folderWorkspaceId: 'home-s' }
    let saved = makeTestBot({ ...b0, chatSessionId: sid, chatAgent: 'claude', launch: sn })
    const ws = folderWorkspaceKey(saved.folderWorkspaceId)
    const tick = () => Math.max(clock, saved.updatedAt + 1)
    type Edit = BotHostUpdates | ((c: Bot) => BotHostUpdates | null)
    type HR = { sessionId: string; agent: Bot['agent'] }
    type HD = { agent: Bot['agent']; launch?: Bot['launch'] | null }
    const bots = {
      list: () => [saved],
      update: async (_id: string, edit: Edit) => {
        const u = typeof edit === 'function' ? edit(saved) : edit
        return (saved = u ? { ...applyBotUpdates(saved, u), updatedAt: tick() } : saved)
      },
      setHome: async (_id: string, _w: 'owner', h: HR, d?: HD) => {
        const n = { ...saved, chatSessionId: h.sessionId, chatAgent: h.agent, updatedAt: tick() }
        return (saved = d ? { ...n, agent: d.agent, ...(d.launch ? { launch: d.launch } : {}) } : n)
      }
    }
    let settings: Record<string, unknown> = {}
    const cats: Record<string, unknown> = TEST_CATALOGS
    const unk = { origin: 'unknown' as const }
    const read = vi.fn(async ({ agent, sessionId }: { agent: string; sessionId?: string }) =>
      sessionId === sid && agent !== rec()?.provider ? unk : (cats[agent] ?? unk)
    )
    const prepareSaved = vi.fn(read)
    const wiring = createBotProviderSwitchWiring({
      botOfRecord: (r) => (r.location.workspaceId === ws ? saved : null),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow bot store stub.
      bots: bots as never,
      getSettings: () => settings
    })
    const sw = vi.spyOn(wiring, 'onProviderSwitched')
    const homeOf = async (t: string) =>
      t === 'claude'
        ? { variable: 'CLAUDE_CONFIG_DIR' as const, path: '/p/claude' }
        : { variable: 'CODEX_HOME' as const, path: `/p/${t}` }
    const baseReg = claudeAndCodexDeclared()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub adapter unused by rig.
    const adapter = {} as never
    const no = { fork: undefined, compact: false, threadGoal: false, rewind: false }
    const bare = (id: 'claude' | 'codex', agent: 'claude' | 'codex' | 'gemini' = id) => {
      const d = baseReg.definition(id)!
      return { definition: { ...d, agent, capabilities: { ...d.capabilities, ...no } }, adapter }
    }
    const defs = [bare('claude'), bare('codex'), bare('codex', 'gemini')]
    const cur = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: sid,
      restartable: true,
      probeOwner: async () => ({ outcome: 'pid-absent' }),
      location: { ...HOST_TEST_LOCATION, workspaceId: ws, workspaceKind: 'folder' },
      attach: { options: sn },
      hostDeps: {
        agents: new StructuredAgentRegistry(defs),
        now: () => (clock += 10),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow modelCatalog stub.
        modelCatalog: { read, prepareSaved, providerStarted: () => {} } as never,
        resolveSwitchAccountHome: homeOf,
        ...wiring
      }
    })
    const dispatched: string[] = []
    cur.dispatch.mockImplementation(async ({ sessionId }) => {
      dispatched.push(cur.store.getRecord(sessionId)?.provider ?? 'unknown')
      return { state: 'admitted' as const }
    })
    const ags = ['claude', 'codex', 'gemini'] as const
    const av = { agents: [...ags], defaultAgent: 'claude' as const, unavailable: {} }
    const res = { ...av, newChatAgents: ags.map((agent) => ({ agent })) }
    vi.spyOn(botAgentChoicesModule, 'hostBotAgentChoices').mockResolvedValue(res)
    let holdHost: Promise<void> | null = null
    const runtime = {
      bots,
      ensureStructuredAgentSessionHost: async () => void (await holdHost),
      structuredAgentModelCatalog: async () => ({ read }),
      requireStore: () => ({ getSettings: () => settings })
    }
    type BotUpd = Parameters<typeof updateBot>[0]['updates']
    const save = (u: BotUpd, c: typeof cli | typeof dsk = cli) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RpcContext.
      updateBot({ botId: saved.id, updates: u }, { caller: c, runtime } as unknown as RpcContext)
    const f = () => cur.store.getConversation(sid)!.currentFence
    const envFor = (p: Record<string, unknown>, m: string) => {
      const e = cur.envelope(p, m, hostTestOperationId())
      return { ...e, sessionId: sid, expectedRuntimeFence: f() }
    }
    const rows = async (pr: string) => {
      const p = await cur.host.history({ sessionId: sid, direction: 'tail' })
      const items = p.ok ? p.page.items : []
      return items.filter((i) => i.body.kind === 'status' && i.body.presentation === pr)
    }
    const stagePick = (ts: { agent: (typeof ags)[number] } | null, desk = true) => {
      const envelope = envFor({ targetSelection: ts }, 'agentSession.setTargetSelection')
      const r = () =>
        cur.host.mutations.setTargetSelection(QUEUED_RIG_CALLER, { envelope, targetSelection: ts })
      return desk ? runWithActiveRpcCaller(dsk, r) : r()
    }
    const eq = (a: unknown, b: unknown) => expect(a).toEqual(b)
    const ok = async (...a: Parameters<typeof cur.send>) =>
      eq((await cur.send(...a).result).ok, true)
    const qOk = (t: string, o?: Parameters<typeof cur.send>[2]) => ok(t, 'queue-if-active', o)
    const turn = async (text: string, id: string) => {
      const n = cur.dispatch.mock.calls.length
      await ok(text, undefined, { internal: true })
      await eventually(() => expect(cur.dispatch.mock.calls.length).toBeGreaterThan(n))
      await cur.settleAccepted(cur.dispatch.mock.calls[n]![0].clientMessageId, id)
    }
    const mail = (text: string, n: number) => {
      const party = { address: `orca_session_id:w-${n}`, terminalHandle: null, orcaSessionId: null }
      const o = { message: 'mail-notice' as const, mailbox: sid, dispatchId: null, messages: [] }
      const senders = [{ name: `w-${n}`, party }]
      const from = { kind: 'agent' as const, senders, orchestration: o }
      return cur.send(text, 'queue-if-active', { internal: true, from }).result
    }
    const rec = () => cur.store.getRecord(sid)
    const pmc = () => rec()?.pendingModelChange
    const stg = () => rec()?.stagedTargetSelection
    const stgBy = () => [stg()?.agent, stg()?.changedBy?.via]
    const msPres = ps.AGENT_SESSION_MODEL_SWITCHED_PRESENTATION
    const lastSw = async (pr: string = ps.AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION) => {
      const b = (await rows(pr)).at(-1)?.body
      return b?.kind === 'status' ? b.harnessSwitch : undefined
    }
    const waitD = (a: string[]) => eventually(() => eq(dispatched, a))
    const lastD = () => cur.dispatch.mock.calls.at(-1)![0]
    const done = (t: string) => cur.settleAccepted(lastD().clientMessageId, t)
    const pick = { targetSelection: { agent: 'codex' as const, options: { model: 'gpt-5.4' } } }
    const pickS = { targetSelection: { agent: 'claude' as const, options: { model: sonnet } } }
    try {
      setStructuredAgentSessionHost(cur.host)
      await save({ launch: { model: opus } })
      const p = pmc()
      eq([p?.fromModel, p?.toModel, p?.changedBy.via], [sonnet, opus, 'cli'])
      eq([p?.fromModelLabel, p?.toModelLabel], ['Sonnet 4.6', 'Opus 4.6'])
      await turn('first', 't-0')
      eq([pmc(), (await rows(msPres)).length], [undefined, 0])
      let rel!: () => void
      holdHost = new Promise<void>((r) => (rel = r))
      const run = [save({ launch: sn }, dsk), save({ launch: { model: haiku } })]
      await eventually(() => eq(saved.launch?.model, haiku))
      rel()
      await Promise.all(run)
      eq([pmc()?.fromModel, pmc()?.toModel, pmc()?.changedBy.via], [opus, haiku, 'cli'])
      await save({ launch: { model: opus } })
      const m0 = pmc()
      await save({ launch: { model: sonnet } })
      const envelope = envFor({ key: 'model', value: opus }, 'agentSession.setOption')
      await cur.host.mutations.setOption(QUEUED_RIG_CALLER, { envelope, key: 'model', value: opus })
      eq([m0, pmc()], [undefined, undefined])
      const midId = await cur.workingSend()
      await save({ launch: { model: haiku } })
      eq((await rows(msPres)).length, 0)
      await cur.settleAccepted(midId, 't-1')
      await turn('after', 't-2')
      const msRows = await rows(msPres)
      const msB = msRows[0]!.body
      const blk = msB.kind === 'status' ? structuredAgentSessionStatusBlock(msB) : null
      const h = blk?.harnessSwitch
      const txt = msB.kind === 'status' ? msB.text : ''
      eq([msRows.length, txt], [1, 'Switched model from Opus 4.6 to Haiku 4.5'])
      eq([h?.fromAgent, h?.toAgent, h?.fromModel, h?.toModel], ['claude', 'claude', opus, haiku])
      eq([h?.fromModelLabel, h?.toModelLabel, h?.changedBy?.via], ['Opus 4.6', 'Haiku 4.5', 'cli'])
      const look = blk ? nativeChatNoticeLook(blk) : null
      eq(look?.kind === 'harness-switched' && look.sameAgent, true)
      await turn('no-dup', 't-3')
      eq((await rows(msPres)).length, 1)
      await save({ launch: sn })
      const orig = cur.store.replaceSessionOptions
      vi.spyOn(cur.store, 'replaceSessionOptions').mockImplementationOnce(async (a) => {
        const changedBy = { at: clock + 5, via: 'cli' as const }
        const pm = { fromModel: haiku, toModel: opus, changedBy }
        const options = { model: opus, effort: 'high' }
        const patch = { sessionId: sid, fence: f(), options, now: clock + 99 }
        await orig({ ...patch, pendingModelChange: pm })
        return orig(a)
      })
      await turn('race', 't-3b')
      eq([rec()?.options, pmc()], [{ model: opus, effort: 'high' }, undefined])
      eq([(await rows(msPres)).length, (await lastSw(msPres))?.toModel], [2, opus])
      dispatched.length = 0
      const activeId = await cur.workingSend()
      await save({ agent: 'codex', launch: { model: 'gpt-5.4' } })
      eq([rec()?.provider, ...stgBy()], ['claude', 'codex', 'cli'])
      const lp = prepareSaved.mock.calls.at(-1)?.[0]
      eq([stg()?.modelLabel, lp?.agent, lp?.sessionId], ['GPT-5.4 Saved', 'codex', undefined])
      await qOk('Queued', pick)
      await save({ agent: 'gemini' })
      await cur.settleAccepted(activeId, 't-4')
      await waitD(['claude', 'gemini'])
      const hs = await lastSw()
      eq([saved.agent, saved.chatAgent, stg()], ['gemini', 'gemini', undefined])
      eq([hs?.fromAgent, hs?.toAgent, hs?.changedBy?.via], ['claude', 'gemini', 'cli'])
      await save({ agent: 'claude', launch: { model: sonnet } })
      await qOk('QueuedSonnet', pickS)
      await save({ launch: { model: opus } })
      await cur.crashRestartHostFromDisk()
      setStructuredAgentSessionHost(cur.host)
      const rp = await cur.host.history({ sessionId: sid, direction: 'tail' })
      eq((await cur.sendNow(rp.ok ? rp.page.queuedMessages![0]!.messageId : '')).ok, true)
      await waitD(['claude', 'gemini', 'claude'])
      eq([rec()?.options, saved.launch, stg()], [op, op, undefined])
      const hsC = await lastSw()
      eq([lastD().executionOptions, hsC?.toModel, hsC?.changedBy?.via], [undefined, opus, 'cli'])
      settings = { agentLaunchChoices: { codex: { model: 'gpt-5.4' } } }
      await save({ agent: 'codex', launch: null })
      await qOk('AfterCancel', pick)
      await stagePick(null)
      await done('t-5')
      await waitD(['claude', 'gemini', 'claude', 'codex'])
      eq([rec()?.provider, saved.agent, saved.launch], ['codex', 'codex', undefined])
      settings = {}
      await done('t-5b')
      await save({ agent: 'claude', launch: sn })
      await save({ launch: op })
      await ok('StaleDesktop', undefined, { fence: f(), ...pickS })
      await waitD(['claude', 'gemini', 'claude', 'codex', 'claude'])
      const hsA = await lastSw()
      eq([rec()?.options, saved.launch, hsA?.toModel, hsA?.changedBy?.via], [op, op, opus, 'cli'])
      await done('t-5c')
      dispatched.length = 0
      await stagePick({ agent: 'codex' }, false)
      const v0 = stg()?.changedBy?.via
      await stagePick({ agent: 'gemini' })
      await save({ agent: 'codex' })
      const s1 = stgBy()
      await save({ agent: 'claude', launch: { model: opus } })
      eq([v0, s1, stgBy()], [undefined, ['gemini', 'composer'], ['gemini', 'composer']])
      await stagePick(null)
      const aId = await cur.workingSend()
      await save({ agent: 'codex' })
      await qOk('Withdrawn', { fence: f(), ...pick })
      await stagePick({ agent: 'gemini' })
      await save({ agent: 'claude', launch: { model: opus } })
      await cur.settleAccepted(aId, 't-6')
      await waitD(['claude', 'claude'])
      eq(stgBy(), ['gemini', 'composer'])
      await done('t-6b')
      await stagePick(null)
      await save({ agent: 'codex' })
      await save({ agent: 'gemini' })
      const s2 = stgBy()
      await save({ agent: 'claude', launch: { model: opus } })
      eq([s2, stg()], [['gemini', 'cli'], undefined])
      const eId = await cur.workingSend()
      await qOk('Explicit', { fence: f(), ...pick })
      await save({ agent: 'codex', launch: { model: 'gpt-5.4' } }, dsk)
      await cur.settleAccepted(eId, 't-7')
      await waitD(['claude', 'claude', 'claude', 'codex'])
      const hsE = await lastSw()
      eq([sw.mock.calls.at(-1)?.[3], hsE?.changedBy], [undefined, undefined])
      eq([hsE?.fromModelLabel, hsE?.toModelLabel], ['Opus 4.6', 'GPT-5.4 Saved'])
      await done('t-7b')
      await save({ agent: 'claude' })
      await turn('Back', 't-8')
      await save({ agent: 'codex' }, dsk)
      const v1 = stg()?.changedBy?.via
      await stagePick(null)
      const dAt = rec()?.defaultSwitchDismissedAt
      await save({ name: 'Renamed Bot' }, dsk)
      eq([v1, Boolean(dAt && saved.updatedAt > dAt)], ['settings', true])
      dispatched.length = 0
      await mail('Stay', 1)
      await waitD(['claude'])
      await mail('Prequeued', 2)
      await save({ launch: { model: 'gpt-5.4' } }, dsk)
      eq([rec()?.defaultSwitchDismissedAt, stg()?.changedBy?.via], [undefined, 'settings'])
      await done('t-9')
      await waitD(['claude', 'codex'])
      await done('t-9b')
      await save({ agent: 'claude' })
      await turn('Back2', 't-10')
      await save({ agent: 'codex' })
      await save({ agent: 'gemini' })
      await ok('StaleX', undefined, { fence: f(), targetSelection: { agent: 'codex' } })
      await waitD(['claude', 'codex', 'claude', 'gemini'])
      const hsB = await lastSw()
      eq([rec()?.provider, saved.agent, hsB?.toAgent], ['gemini', 'gemini', 'gemini'])
      eq([sw.mock.calls.at(-1)?.[3], hsB?.changedBy?.via], ['default-follow', 'cli'])
    } finally {
      vi.restoreAllMocks()
      setStructuredAgentSessionHost(null)
      await cur.dispose()
    }
  })
})
