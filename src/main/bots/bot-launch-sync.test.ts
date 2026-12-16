import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { formatOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { applyBotUpdates, type BotHostUpdates } from '../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import * as botAgentChoicesModule from '../runtime/rpc/methods/bots-agent-choices'
import { updateBot } from '../runtime/rpc/methods/bots-update'
import type { RpcContext } from '../runtime/rpc/core'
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
        efforts: [
          { value: 'low', label: 'Low' },
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' }
        ],
        supportsFastMode: false
      },
      {
        id: 'claude-opus-4-6',
        label: 'Opus 4.6',
        isDefault: false,
        efforts: [
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' }
        ],
        supportsFastMode: true
      }
    ]
  },
  antigravity: {
    origin: 'probe' as const,
    fetchedAt: 1,
    models: [
      {
        id: 'gemini-4-neon',
        label: 'Neon',
        isDefault: true,
        efforts: [
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' }
        ]
      }
    ]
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
})
