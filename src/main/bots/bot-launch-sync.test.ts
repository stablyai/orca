import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionModelCatalogResult } from '../../shared/agent-session/agent-session-wire'
import type { AgentModelCatalogService } from '../native-chat/agent-model-catalog/agent-model-catalog-service-contract'
import { acpStructuredAgentDefinition } from '../acp/session/acp-structured-agent-definitions'
import { DSH_LAUNCH_SPEC } from '../dsh/dsh-acp-launch-spec'
import type { StructuredAgentSessionAdapter } from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { StructuredAgentRegistry } from '../native-chat/agent-session-wire/providers/structured-agent-registry'
import type { Bot } from '../../shared/bot-types'
import { formatOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { applyBotUpdates, type BotHostUpdates } from '../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { withBotWorkerDefaults } from '../runtime/rpc/methods/orchestration/worker/start/worker-defaults'
import { updateBot } from '../runtime/rpc/methods/bots-update'
import type { RpcContext } from '../runtime/rpc/core'
import { makeTestBot } from './bot.test-fixture'
import { botLaunchOptionsMatch, botStartOptions } from './bot-start-options'
import { BotGroupStore } from './bot-group-store'
import { CLIENT_UI_METHODS } from '../runtime/rpc/methods/client-state/client-ui'
import { canonicalStructuredSessionModel } from '../native-chat/agent-session-wire/options/structured-agent-session-pick-reply'
import { dispatchStructuredAgentSessionComposerCommand } from '../../shared/agent-session/view/structured-agent-session-composer'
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

function catalogRow(id: string, ...efforts: string[]) {
  return {
    id,
    label: id,
    isDefault: false,
    efforts: efforts.map((value) => ({ value, label: value }))
  }
}

function savedCatalog(read: AgentModelCatalogService['read']): AgentModelCatalogService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host uses only these catalog methods in this rig.
  return {
    read,
    peek: () => null,
    providerStarted: () => {},
    recordLiveListing: () => {}
  } as unknown as AgentModelCatalogService
}

describe('bot launch settings apply on the next turn', () => {
  it('propagates updates to warm and batched at-rest home chats, skips non-eligible chats, and preserves in-flight clears', async () => {
    const m = 'claude-sonnet-4-6'
    const sonnet = { model: m, effort: 'medium' }
    const workerId = testOrcaSessionId('bot-home-worker')
    const groupId = 'bot-group-member-room1-bot1'
    const threadId = 'bot-group-member-thread1-bot1'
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
      hostDeps: {
        modelCatalog: savedCatalog(async () => ({
          origin: 'probe',
          fetchedAt: 1,
          listingNamesConfiguredModel: true,
          models: [
            { ...catalogRow(m, 'low', 'medium', 'high'), isDefault: true },
            catalogRow('claude-opus-4-6', 'low', 'medium', 'high')
          ]
        }))
      },
      attach: { options: { ...sonnet, fastMode: 'true', interactionMode: 'plan' } }
    })
    const db = new OrchestrationDb(':memory:')
    new BotGroupStore(db).put({
      id: 'group-1',
      name: 'Group',
      hostId: 'local',
      revision: 1,
      folder: 'group-1',
      folderWorkspaceId: 'group-1',
      createdAt: 1,
      replyMode: { kind: 'all' },
      members: [{ botId: saved.id, sessionId: groupId }],
      threads: [
        { id: 'thread-1', createdAt: 1, members: [{ botId: saved.id, sessionId: threadId }] }
      ]
    })
    try {
      const listAuto = vi.fn(() => ({ automations: [] }))
      const rememberCodexChatPicks = vi.fn()
      setStructuredAgentSessionHost(cur.host)
      const editBot = async (
        _id: string,
        edit: BotHostUpdates | ((c: Bot) => BotHostUpdates | null)
      ) => {
        const u = typeof edit === 'function' ? edit(saved) : edit
        saved = u ? { ...applyBotUpdates(saved, u), updatedAt: saved.updatedAt + 1 } : saved
        return saved
      }
      const runtime = {
        bots: { enabled: () => true, list: () => [saved], update: editBot },
        ensureStructuredAgentSessionHost: async () => undefined,
        updateClientNativeChatSessionOptions: rememberCodexChatPicks,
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
        const res = await cur.send(text, undefined, {
          fence: cur.store.getRecord('home-chat')?.lease.runtimeFence,
          ...(carried ? { carried } : { internal: true })
        }).result
        expect(res).toMatchObject({ ok: true })
        await eventually(() => expect(cur.dispatch.mock.calls.length).toBeGreaterThan(idx))
        const d = cur.dispatch.mock.calls[idx]![0]
        if (settle) {
          await cur.settleAccepted(d.clientMessageId, settle)
        }
        return d
      }
      const rec = (id: string) => cur.store.getRecord(id)?.options
      const pick = async (id: string, key: string, value: string) => {
        const result = await cur.host.setOption(QUEUED_RIG_CALLER, {
          key,
          value,
          envelope: {
            ...cur.envelope({ key, value }, 'agentSession.setOption', hostTestOperationId(), id),
            expectedRuntimeFence: cur.store.getRecord(id)!.lease.runtimeFence
          }
        })
        return result.ok
      }
      await send('t1', 't-1')
      const opens = cur.starts.mock.calls.length
      await save({ model: m, options: { effort: 'high' } })
      expect(listAuto).not.toHaveBeenCalled()
      expect(rec('home-chat')).toEqual({ model: m, effort: 'high', interactionMode: 'plan' })
      const t2 = await send('t2')
      expect(cur.starts.mock.calls.length).toBeGreaterThan(opens)
      expect(t2.executionOptions).toMatchObject({ model: m, effort: 'high', fastMode: 'false' })
      await cur.settleAccepted(t2.clientMessageId, 't-2')
      await seed('other-ws', sonnet, 'folder:unrelated')
      await seed('other-provider', { model: 'gpt-5.4' }, undefined, true)
      await seed('codex-outside', { model: 'gpt-5.4' }, 'folder:unrelated', true)
      await seed(groupId, { model: m, effort: 'high' })
      await seed(threadId, { model: m, effort: 'high' }, 'folder:group')
      expect(await pick(threadId, 'effort', 'low')).toBe(true)
      await seed('worktree-chat', sonnet, 'worktree:regular')
      expect(await pick('worktree-chat', 'effort', 'low')).toBe(true)
      expect(await pick('worktree-chat', 'model', 'claude-haiku-4-5')).toBe(true)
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
      expect(rec('other-ws')).toEqual(sonnet)
      expect(rec(groupId)).toEqual(next)
      expect(rec(threadId)).toEqual({ model: next.model, effort: 'low' })
      expect(rec('worktree-chat')).toEqual({ model: 'claude-haiku-4-5', effort: 'low' })
      expect(rec('other-provider')).toEqual({ model: 'gpt-5.4' })
      expect(rec(workerId)).toEqual({ model: 'claude-haiku-4-5' })
      await eventually(() => expect(seen).toContain('claude-opus-4-6:high'))
      unsub()
      const opensBeforeT3 = cur.starts.mock.calls.length
      const t3 = await send('t3')
      expect(cur.starts.mock.calls.length).toBeGreaterThan(opensBeforeT3)
      expect(t3.executionOptions).toMatchObject({ ...next, interactionMode: 'plan' })
      const activeFence = cur.store.getRecord('home-chat')!.lease.runtimeFence
      const q = await cur.send('queued', 'queue-if-active', { internal: true, fence: activeFence })
        .result
      expect(q).toMatchObject({ ok: true })
      const activeChild = cur.host.collaboratorsForTests().sessions.get('home-chat')?.child
      await save(null)
      expect(cur.host.agentRunning('home-chat')).toBe(true)
      expect(cur.host.collaboratorsForTests().sessions.get('home-chat')?.child).toBe(activeChild)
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
      expect(await pick('home-chat', 'effort', 'low')).toBe(true)
      const slash = await dispatchStructuredAgentSessionComposerCommand('/model claude-opus-4-6', {
        agent: 'claude',
        snapshot: [],
        invokeAction: async () => false,
        setOption: (key, value) => pick('home-chat', key, String(value))
      })
      expect(slash).toMatchObject({ handled: true, accepted: true })
      expect(rec('home-chat')).toMatchObject({ model: 'claude-opus-4-6', effort: 'low' })
      const legacyWrite = CLIENT_UI_METHODS.find(
        (method) => method.name === 'settings.mutateNativeChatSessionOptions'
      )!
      await legacyWrite.handler(
        {
          type: 'apply-picks',
          agent: 'claude',
          sessionId: 'home-chat',
          picks: [{ modelId: 'claude-opus-4-6', optionId: 'model', value: 'claude-opus-4-6' }]
        },
        ctx
      )
      expect(saved.launch).toBeUndefined()
      const codexMutation = {
        type: 'apply-picks',
        agent: 'codex',
        sessionId: 'codex-outside',
        picks: [{ modelId: 'gpt-5.4', optionId: 'model', value: 'gpt-5.4' }]
      } as const
      await legacyWrite.handler(codexMutation, ctx)
      expect(rememberCodexChatPicks).toHaveBeenCalledWith(codexMutation)
      await save({ model: m, options: { effort: 'medium' } })
      expect(rec('home-chat')).toMatchObject({ model: 'claude-opus-4-6', effort: 'low' })
      expect(rec(threadId)).toMatchObject({ model: m, effort: 'low' })
      const caller = {
        sessionId: workerId,
        orcaSessionId: workerId,
        workspaceId: ws,
        paneKey: null,
        terminalHandle: null,
        address: formatOrcaSessionAddress(workerId)
      }
      const task = {
        from: caller.address,
        agent: 'claude',
        worktree: 'new-child',
        spec: 'A fresh task'
      }
      expect(withBotWorkerDefaults(ctx.runtime, task, caller)).toMatchObject({
        model: 'claude-haiku-4-5',
        effort: undefined
      })
      expect(
        withBotWorkerDefaults(ctx.runtime, task, {
          ...caller,
          workspaceId: 'worktree:regular'
        })
      ).toEqual(task)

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
})

it('saves only compatible efforts after a bot model switch and lets the next DSH turn proceed', async () => {
  const flash = 'deepseek-official/deepseek-v4-flash'
  const pro = 'deepseek-official/deepseek-v4-pro'
  const live = 'home-chat'
  const supported = 'supported-chat'
  const fallback = 'fallback-chat'
  const invalid = 'invalid-chat'
  const unknown = 'unknown-chat'
  const rows: AgentSessionModelCatalogResult = {
    origin: 'probe',
    fetchedAt: 1,
    models: [
      catalogRow('["deepseek-official","deepseek-v4-flash"]', 'low', 'high'),
      catalogRow('["deepseek-official","deepseek-v4-pro"]', 'low', 'max', 'default')
    ]
  }
  const attach = {
    agent: 'dsh' as const,
    provider: 'dsh',
    providerHandle: undefined,
    accountHome: { variable: 'DSH_HOME', path: '/fixture/dsh' },
    options: { model: flash }
  }
  const cur = await createQueuedMessageTestRig({
    sessionId: live,
    restartable: true,
    linksOnOpen: true,
    attach,
    hostDeps: {
      agents: new StructuredAgentRegistry([
        {
          definition: acpStructuredAgentDefinition(DSH_LAUNCH_SPEC),
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host invokes the rig adapter.
          adapter: {
            copyConversation: () => {
              throw new Error('unused')
            }
          } as unknown as StructuredAgentSessionAdapter
        }
      ]),
      modelCatalog: savedCatalog(async ({ sessionId }) =>
        sessionId === unknown ? { origin: 'unknown' } : rows
      )
    }
  })
  try {
    for (const [sessionId, effort] of [
      [live, 'high'],
      [supported, 'low'],
      [fallback, 'high'],
      [invalid, 'high'],
      [unknown, 'high']
    ] as const) {
      if (sessionId !== live) {
        const params = hostTestAttachParams(null, attach)
        params.envelope.sessionId = sessionId
        expect(await cur.host.create(QUEUED_RIG_CALLER, params)).toMatchObject({ ok: true })
      }
      const fence = cur.store.getRecord(sessionId)!.lease.runtimeFence
      await cur.store.updateRecord(sessionId, {
        kind: 'pick-option',
        args: { sessionId, fence, key: 'effort', value: effort, models: undefined, now: 1 }
      })
    }
    await cur.host.mutations.applyLaunchOptionsBatch([live], {
      provider: 'dsh',
      previousOptions: { model: flash },
      options: { model: pro }
    })
    await cur.host.mutations.applyLaunchOptionsBatch([supported, fallback, unknown], {
      provider: 'dsh',
      previousOptions: { model: flash },
      options: { model: pro, effort: 'max' }
    })
    await cur.host.mutations.applyLaunchOptionsBatch([invalid], {
      provider: 'dsh',
      previousOptions: { model: flash },
      options: { model: pro, effort: 'high' }
    })
    expect(cur.store.getRecord(live)?.options).toEqual({ model: pro })
    expect(cur.store.getRecord(supported)).toMatchObject({
      options: { model: pro, effort: 'low' },
      launchOptionOverrides: { effort: true }
    })
    expect(cur.store.getRecord(fallback)?.options).toEqual({ model: pro, effort: 'max' })
    expect(cur.store.getRecord(fallback)?.launchOptionOverrides).toBeUndefined()
    expect(cur.store.getRecord(unknown)?.options).toEqual({ model: pro })
    expect(cur.store.getRecord(invalid)?.options).toEqual({ model: pro })
    const { result } = cur.send('Continue', undefined, {
      internal: true,
      fence: cur.store.getRecord(live)?.lease.runtimeFence
    })
    expect(await result).toMatchObject({ ok: true })
    await eventually(() => expect(cur.dispatch.mock.calls).toHaveLength(1))
    const input = cur.dispatch.mock.calls[0]![0]
    expect(input.executionOptions?.model).toBe(pro)
    expect(input.executionOptions?.effort).toBeUndefined()
    await cur.settleAccepted(input.clientMessageId, 'turn-1')
  } finally {
    await cur.dispose()
  }
})

it('uses the bot launch for foreground and background sessions and resolves advertised aliases', async () => {
  const bot = makeTestBot({
    agent: 'claude',
    launch: { model: 'claude-sonnet-4-6', options: { effort: 'high' } }
  })
  const expected = { model: 'claude-sonnet-4-6', effort: 'high' }
  expect(botStartOptions(() => ({}), bot, false)).toEqual(expected)
  expect(botStartOptions(() => ({}), bot, true)).toEqual(expected)
  const deps = {
    modelCatalog: {
      read: async () => ({
        origin: 'probe' as const,
        fetchedAt: 1,
        models: [
          {
            id: 'sonnet',
            resolvedModel: 'claude-sonnet-4-6',
            label: 'Sonnet',
            isDefault: false,
            efforts: []
          }
        ]
      })
    }
  }
  expect(await canonicalStructuredSessionModel(deps, 'claude', 'sonnet', {})).toBe(
    'claude-sonnet-4-6'
  )
  expect(await canonicalStructuredSessionModel(deps, 'claude', 'gateway/sonnet', {})).toBe(
    'gateway/sonnet'
  )
})
