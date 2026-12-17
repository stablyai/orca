import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { formatOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION,
  AGENT_SESSION_MODEL_SWITCHED_PRESENTATION
} from '../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { structuredAgentSessionStatusBlock } from '../../shared/agent-session/view/structured-agent-session-status-block'
import { nativeChatNoticeLook } from '../../shared/native-chat/transcript/notices/native-chat-notice'
import { applyBotUpdates, type BotHostUpdates } from '../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER
} from '../runtime/rpc/callers/rpc-caller-identity'
import * as botAgentChoicesModule from '../runtime/rpc/methods/bots-agent-choices'
import { updateBot } from '../runtime/rpc/methods/bots-update'
import type { RpcContext } from '../runtime/rpc/core'
import { createBotProviderSwitchWiring } from './bot-provider-switch-sync'
import { makeTestBot } from './bot.test-fixture'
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
    models: [{ id: 'gpt-5.4', label: 'GPT-5.4', isDefault: true, efforts: [] }]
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
    const [sonnet, opus, haiku, sid] = [
      'claude-sonnet-4-6',
      'claude-opus-4-6',
      'claude-haiku-4-5',
      'owner-home'
    ]
    let saved = makeTestBot({
      id: 'bot-stage',
      agent: 'claude',
      folderWorkspaceId: 'home-bot-stage',
      chatSessionId: sid,
      chatAgent: 'claude',
      launch: { model: sonnet }
    })
    const ws = folderWorkspaceKey(saved.folderWorkspaceId)
    const tick = () => Math.max(clock, saved.updatedAt + 1)
    type Edit = BotHostUpdates | ((c: Bot) => BotHostUpdates | null)
    const bots = {
      list: () => [saved],
      update: async (_id: string, edit: Edit) => {
        const u = typeof edit === 'function' ? edit(saved) : edit
        return (saved = u ? { ...applyBotUpdates(saved, u), updatedAt: tick() } : saved)
      },
      setHome: async (
        _id: string,
        _w: 'owner',
        h: { sessionId: string; agent: Bot['agent'] },
        d?: { agent: Bot['agent'] }
      ) =>
        (saved = {
          ...saved,
          chatSessionId: h.sessionId,
          chatAgent: h.agent,
          ...d,
          updatedAt: tick()
        })
    }
    const cats: Record<string, unknown> = TEST_CATALOGS
    const read = async ({ agent }: { agent: string }) =>
      cats[agent] ?? { origin: 'unknown' as const }
    const wiring = createBotProviderSwitchWiring({
      botOfRecord: (r) => (r.location.workspaceId === ws ? saved : null),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow bot store stub.
      bots: bots as never,
      getSettings: () => ({})
    })
    const homeOf = async (t: string) =>
      t === 'codex'
        ? { variable: 'CODEX_HOME' as const, path: '/p/codex' }
        : { variable: 'CLAUDE_CONFIG_DIR' as const, path: '/p/claude' }
    const cur = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: sid,
      restartable: true,
      location: { ...HOST_TEST_LOCATION, workspaceId: ws, workspaceKind: 'folder' },
      attach: { options: { model: sonnet } },
      hostDeps: {
        now: () => (clock += 10),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow modelCatalog stub.
        modelCatalog: { read, providerStarted: () => {} } as never,
        resolveSwitchAccountHome: homeOf,
        ...wiring
      }
    })
    const dispatched: string[] = []
    cur.dispatch.mockImplementation(async ({ sessionId }) => {
      const p = cur.store.getRecord(sessionId)?.provider ?? 'unknown'
      dispatched.push(p)
      const id = { provider: 'claude' as const, sessionId, uuid: `${p}-${dispatched.length}` }
      return { state: 'accepted', providerIdentity: id }
    })
    const agents = ['claude', 'codex', 'gemini'] as const
    const newChatAgents = agents.map((agent) => ({ agent }))
    const avail = {
      agents: [...agents],
      defaultAgent: 'claude' as const,
      newChatAgents,
      unavailable: {}
    }
    vi.spyOn(botAgentChoicesModule, 'hostBotAgentChoices').mockResolvedValue(avail)
    const runtime = {
      bots,
      ensureStructuredAgentSessionHost: async () => undefined,
      structuredAgentModelCatalog: async () => ({ read }),
      requireStore: () => ({ getSettings: () => ({}) })
    }
    const save = (
      updates: Parameters<typeof updateBot>[0]['updates'],
      caller: typeof LOCAL_CLI_RPC_CALLER | typeof DESKTOP_RPC_CALLER = LOCAL_CLI_RPC_CALLER
    ) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RpcContext.
      updateBot({ botId: saved.id, updates }, { caller, runtime } as unknown as RpcContext)
    const envFor = (payload: Record<string, unknown>, method: string) => ({
      ...cur.envelope(payload, method, hostTestOperationId()),
      sessionId: sid,
      expectedRuntimeFence: cur.store.getConversation(sid)!.currentFence
    })
    const statusRows = async (pres: string) => {
      const p = await cur.host.history({ sessionId: sid, direction: 'tail' })
      return p.ok
        ? p.page.items.filter((i) => i.body.kind === 'status' && i.body.presentation === pres)
        : []
    }
    const stagePick = (targetSelection: { agent: 'claude' | 'codex' } | null) => {
      const envelope = envFor({ targetSelection }, 'agentSession.setTargetSelection')
      return cur.host.mutations.setTargetSelection(QUEUED_RIG_CALLER, { envelope, targetSelection })
    }
    const turn = async (text: string, id: string) => {
      const n = cur.dispatch.mock.calls.length
      expect((await cur.send(text, undefined, { internal: true }).result).ok).toBe(true)
      await eventually(() => expect(cur.dispatch.mock.calls.length).toBeGreaterThan(n))
      await cur.settleAccepted(cur.dispatch.mock.calls[n]![0].clientMessageId, id)
    }
    const mail = (text: string, n: number) => {
      const party = { address: `orca_session_id:w-${n}`, terminalHandle: null, orcaSessionId: null }
      const orchestration = {
        message: 'mail-notice' as const,
        mailbox: sid,
        dispatchId: null,
        messages: []
      }
      const from = { kind: 'agent' as const, senders: [{ name: `w-${n}`, party }], orchestration }
      return cur.send(text, undefined, { internal: true, from }).result
    }
    const rec = () => cur.store.getRecord(sid)
    const pmc = () => rec()?.pendingModelChange
    const msPres = AGENT_SESSION_MODEL_SWITCHED_PRESENTATION
    const hsPres = AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
    const eq = (a: unknown, b: unknown) => expect(a).toEqual(b)
    try {
      setStructuredAgentSessionHost(cur.host)
      await save({ launch: { model: opus } })
      const p0 = pmc()
      eq(p0?.fromModel, sonnet)
      eq(p0?.toModel, opus)
      eq(
        [p0?.fromModelLabel, p0?.toModelLabel, p0?.changedBy.via],
        ['Sonnet 4.6', 'Opus 4.6', 'cli']
      )
      await turn('first', 't-0')
      eq([pmc(), (await statusRows(msPres)).length], [undefined, 0])
      await save({ launch: { model: sonnet } })
      await save({ launch: { model: haiku } })
      eq([pmc()?.fromModel, pmc()?.toModel], [opus, haiku])
      await save({ launch: { model: opus } })
      expect(pmc()).toBeUndefined()
      await save({ launch: { model: sonnet } })
      const envelope = envFor({ key: 'model', value: opus }, 'agentSession.setOption')
      await cur.host.mutations.setOption(QUEUED_RIG_CALLER, { envelope, key: 'model', value: opus })
      expect(pmc()).toBeUndefined()
      const midId = await cur.workingSend()
      await save({ launch: { model: haiku } })
      eq((await statusRows(msPres)).length, 0)
      await cur.settleAccepted(midId, 't-1')
      await turn('after', 't-2')
      const msRows = await statusRows(msPres)
      eq(msRows.length, 1)
      const msBody = msRows[0]!.body
      const hs0 = msBody.kind === 'status' ? msBody.harnessSwitch : undefined
      eq(msBody.kind === 'status' ? msBody.text : '', 'Switched model from Opus 4.6 to Haiku 4.5')
      eq(
        [hs0?.fromAgent, hs0?.toAgent, hs0?.fromModel, hs0?.toModel],
        ['claude', 'claude', opus, haiku]
      )
      eq(
        [hs0?.fromModelLabel, hs0?.toModelLabel, hs0?.changedBy?.via],
        ['Opus 4.6', 'Haiku 4.5', 'cli']
      )
      const blk = msBody.kind === 'status' ? structuredAgentSessionStatusBlock(msBody) : null
      const nt = blk ? nativeChatNoticeLook(blk) : null
      eq(
        nt?.kind === 'harness-switched' ? [nt.sameAgent, nt.fromModelLabel, nt.toModelLabel] : null,
        [true, 'Opus 4.6', 'Haiku 4.5']
      )
      await turn('no-dup', 't-3')
      eq((await statusRows(msPres)).length, 1)

      dispatched.length = 0
      const activeId = await cur.workingSend()
      await save({ agent: 'codex', launch: { model: 'gpt-5.4' } })
      const st = rec()?.stagedTargetSelection
      eq(
        [rec()?.provider, st?.agent, st?.changedBy?.via, typeof st?.modelLabel],
        ['claude', 'codex', 'cli', 'string']
      )
      eq(st?.options, { model: 'gpt-5.4' })
      await cur.settleAccepted(activeId, 't-4')
      await bots.update('bot-stage', { agent: 'gemini' })
      const pick = { targetSelection: { agent: 'codex' as const, options: { model: 'gpt-5.4' } } }
      eq((await cur.send('Explicit', undefined, pick).result).ok, true)
      await eventually(() => eq(rec()?.provider, 'codex'))
      eq([saved.agent, saved.chatAgent, ...dispatched], ['gemini', 'codex', 'claude', 'codex'])
      const div = (await statusRows(hsPres))[0]
      const hs = div?.body.kind === 'status' ? div.body.harnessSwitch : undefined
      eq(
        [hs?.fromAgent, hs?.toAgent, hs?.fromModel, hs?.toModel],
        ['claude', 'codex', haiku, 'gpt-5.4']
      )
      eq(
        [typeof hs?.fromModelLabel, typeof hs?.toModelLabel, hs?.changedBy?.via],
        ['string', 'string', 'cli']
      )
      await cur.settleAccepted(cur.dispatch.mock.calls.at(-1)![0].clientMessageId, 't-5')
      await save({ agent: 'codex' }, DESKTOP_RPC_CALLER)
      await stagePick({ agent: 'claude' })
      await save({ launch: { model: 'gpt-5.4' } }, DESKTOP_RPC_CALLER)
      const st2 = rec()?.stagedTargetSelection
      eq([st2?.agent, st2?.changedBy?.via], ['claude', 'composer'])
      await save({ agent: 'claude' })
      eq(rec()?.stagedTargetSelection?.changedBy?.via, 'cli')
      await save({ agent: 'codex' })
      eq(rec()?.stagedTargetSelection, undefined)
      await save({ agent: 'claude' }, DESKTOP_RPC_CALLER)
      eq(rec()?.stagedTargetSelection?.changedBy?.via, 'settings')
      clock = Math.max(clock, saved.updatedAt + 100)
      await stagePick(null)
      eq(rec()?.stagedTargetSelection, undefined)
      expect(rec()?.defaultSwitchDismissedAt).toBeGreaterThanOrEqual(saved.updatedAt)
      await mail('Stay', 1)
      await eventually(() => eq(dispatched, ['claude', 'codex', 'codex']))
      await mail('Prequeued', 2)
      await save({ launch: { model: sonnet } }, DESKTOP_RPC_CALLER)
      eq(rec()?.defaultSwitchDismissedAt, undefined)
      eq(rec()?.stagedTargetSelection?.changedBy?.via, 'settings')
      await cur.settleAccepted(cur.dispatch.mock.calls.at(-1)![0].clientMessageId, 't-6')
      await eventually(() => eq(rec()?.provider, 'claude'))
      eq(dispatched, ['claude', 'codex', 'codex', 'claude'])
    } finally {
      vi.restoreAllMocks()
      setStructuredAgentSessionHost(null)
      await cur.dispose()
    }
  })
})
