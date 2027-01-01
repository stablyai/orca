import { deriveAccountQuotaDemand } from '#shared/agent-accounts/next-account-in-order'
import * as support from '../providers/structured-agent-session-provider-support'
import { discoverChats } from '../../../runtime/agent-session/installation/manual-switch-chats'
import type {
  Batch,
  Pick as AccountPick
} from '../../../runtime/agent-session/installation/manual-switch-selection'
import * as cuts from './structured-agent-session-usage-limit-disposition'
import { claudeChatSidecar } from '../../../claude/structured/launch/claude-chat-account'
import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import {
  sendUsageLimitContinue,
  type UsageLimitContinueSendCut
} from './structured-agent-session-usage-limit-send'
import { expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store } from '../../../persistence/loading-store/store'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import { createClaudeAccountRouting } from '../host/testing/structured-agent-session-claude-account-routing.test-fixture'
import { StructuredAgentAccountHomes } from '../../../runtime/session-tabs/chat/structured-session-account-home'
import * as routes from '../../../runtime/agent-session/launch/structured-agent-account-route'
import {
  selectedMoveTarget,
  SelectedAccountChats
} from './structured-agent-session-usage-limit-selected'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import {
  HIT,
  NEXT,
  ENDED,
  SWITCHED,
  CUT,
  reading
} from './structured-agent-session-usage-limit-account-hold.test-fixture'

it('targets the selected account only for a moved cut with a current witness', async () => {
  const admitted: [string, string | null | undefined][] = []
  let scheduled = false
  const holds = new UsageLimitAccountHolds(async () => scheduled)
  let witness = 'c'
  type Mode = 'move' | 'stale' | 'changed' | 'missing' | 'reset' | 'legacy' | 'antigravity'
  const run = async (id: string, mode: Mode, selectedAccount?: string) => {
    let current = true
    const provider = mode === 'antigravity' || selectedAccount ? 'antigravity' : 'codex'
    const home = {
      variable: provider === 'antigravity' ? 'GEMINI_HOME' : HIT.variable,
      path: `/homes/${id}`
    }
    const record = agentSessionRecordFixture({
      sessionId: id,
      provider,
      providerHandleChain:
        provider === 'antigravity'
          ? [
              {
                linkId: id,
                origin: 'created',
                mintedAtFence: 3,
                observedAt: ENDED,
                handle: {
                  agent: provider,
                  transport: 'acp',
                  nativeId: id,
                  resumeCursor: JSON.stringify({ v: 1, auth: 'agy-login', model: 'gemini-2.5-pro' })
                }
              }
            ]
          : [],
      accountHome: home,
      launchedAccount: { fence: 3, accountId: id, route: 'managed', accountHome: home }
    })
    const raw = {
      ...CUT,
      chain: 0,
      turnEndedAt: ENDED,
      ...(mode === 'reset' ? { resetsAt: SWITCHED } : {})
    }
    const launch = mode === 'reset' ? home : { ...NEXT, variable: home.variable }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this send reads only the host record, witness and usage scope.
    const host = {
      store: {
        getRecord: () => record,
        hostId: record.location.executionHostId,
        listVisibleSessionIds: () => [id],
        listBackgroundSessionIds: () => [],
        isSessionTabVisible: () => true
      },
      logger: {
        warn: (message: string) => {
          throw new Error(message)
        }
      },
      adapter: { usageLimitWork: () => ({ command: false, schedule: scheduled }) },
      launchAccountHome: async () => launch,
      usageLimitAutoContinue: {
        isWorkspaceAsleep: () => false,
        accountWitness: () => witness,
        launchAccountId: () => selectedAccount,
        accountUsage: async () => ({
          scope: launch.path,
          account: {
            key: launch.path,
            read: () => reading({ usedPercent: 5, resetsAt: SWITCHED + 3600000 }),
            refresh: () => true
          }
        })
      }
    } as unknown as UsageLimitContinueDeps['host']
    await holds.attribute(id, host, raw, SWITCHED)
    const deps: UsageLimitContinueDeps = {
      host,
      sessions: new Map([[id, record]]),
      readLoadedCut: async () => raw,
      readSavedCut: async () => null,
      now: () => SWITCHED + 20000,
      publish: () => {},
      serialize: (_, run) => run(),
      moveTarget:
        mode === 'legacy'
          ? undefined
          : ({ binding }) => {
              if (mode === 'missing') {
                return { kind: 'wait' }
              }
              return {
                kind: 'move',
                target: { accountId: 'c', current: () => current && binding.witness === witness }
              }
            },
      send: async (params) => {
        if (mode === 'stale') {
          current = false
        } else if (mode === 'changed') {
          witness = 'd'
        }
        await params.beforeRun?.()
        admitted.push([params.envelope.sessionId, params.targetAccount?.accountId])
        const clientMessageId = params.envelope.clientOperationId
        return {
          ok: true,
          replayed: false,
          fence: 1,
          cursor: { epoch: 'fixture', sequence: 1 },
          value: {
            clientMessageId,
            queued: { messageId: clientMessageId, position: 1, state: 'waiting' }
          }
        }
      }
    }
    const cold = new UsageLimitColdCuts({
      ...deps,
      logger: host.logger,
      switchReset: holds.withSwitchReset
    })
    const cut = holds.withSwitchReset(id, raw)
    expect(cut.resetsAt).toBe(SWITCHED)
    if (mode === 'antigravity') {
      const selected = new SelectedAccountChats({
        deps,
        holds,
        cold,
        attempts: new Map(),
        available: () => true,
        activeCut: (_, c) => c,
        tick: async () => {}
      })
      await selected.enqueue({
        provider,
        switchedAt: SWITCHED,
        current: () => true,
        usable: (_, model, group) =>
          deriveAccountQuotaDemand({ provider, model, group }).scope === 'gemini'
      })
      const pending = selected.take(id, cut)
      expect(pending).toBeDefined()
      await pending?.send()
      return
    }
    await sendUsageLimitContinue({
      deps,
      holds,
      cold,
      id,
      attempts: new Map(),
      cut: { ...cut, resetsAt: SWITCHED },
      eligible: (_, c): c is UsageLimitContinueSendCut => c.resetsAt === SWITCHED
    })
  }
  await run('a', 'move')
  await run('b', 'stale')
  await run('missing', 'missing')
  await run('changed', 'changed')
  await run('other', 'antigravity')
  holds.beginPass()
  await run('legacy', 'legacy')
  holds.beginPass()
  witness = 'reset'
  await run('reset', 'reset')
  // A manual pick while the timer is running must not let reset delivery retire its agent.
  holds.beginPass()
  witness = 'manual'
  scheduled = true
  await run('timer', 'reset', 'B')
  expect(admitted.some(([id]) => id === 'timer')).toBe(false)
  scheduled = false
  holds.beginPass()
  await run('timer', 'reset', 'B')
  expect(admitted).toEqual([
    ['a', 'c'],
    ['other', undefined],
    ['legacy', undefined],
    ['reset', undefined],
    ['timer', undefined]
  ])
})

it('keeps the limit on its own account while previewing a move to the selected account', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-cut-'))
  vi.spyOn(routes, 'manualAccountMovesEnabled').mockImplementation((p) => p === 'claude')
  const accounts = createClaudeAccountRouting().install(root, () => {
    throw new Error('no launch')
  })
  try {
    const store = new Store({ serializedState: JSON.stringify(getDefaultPersistedState(root)) })
    accounts.settings.activeClaudeManagedAccountIdsByRuntime = {
      host: 'b',
      wsl: {},
      hostPick: { id: 'b', by: 'person', keep: true }
    }
    const homes = new StructuredAgentAccountHomes({
      requireStore: () => store,
      getAccounts: () => ({
        getClaudeConfigDirectory: () => accounts.systemHome.path,
        prepareHostAgentLaunch: async () => {}
      }),
      getCodexLaunchPreparer: () => null,
      getCodexLaunchHomeReader: () => null,
      launchEnv: () => ({}),
      resolveWorktreePath: async () => root
    })
    const recordFor = (sessionId: string, accountId: 'a' | 'b') => {
      const accountHome = accountId === 'a' ? accounts.homeA : accounts.homeB
      return agentSessionRecordFixture({
        sessionId,
        provider: 'claude',
        accountHome,
        providerHandleChain: [
          {
            linkId: sessionId,
            handle: claudeProviderHandle(sessionId, null),
            origin: 'created',
            mintedAtFence: CUT.fence,
            observedAt: ENDED
          }
        ],
        launchedAccount: { route: 'managed', accountId, accountHome, fence: CUT.fence }
      })
    }
    const a = recordFor('first', 'a')
    const system = await claudeChatSidecar(
      {
        ...a,
        launchedAccount: { route: 'system', accountHome: accounts.systemHome, fence: CUT.fence }
      },
      {}
    )
    expect(system?.home).toBe(accounts.systemHome.path)
    expect(system?.env.CLAUDE_CONFIG_DIR).toBeUndefined()
    const b = recordFor('second', 'b')
    const raw = { ...CUT, chain: 0, turnEndedAt: ENDED, resetsAt: SWITCHED + 7200000 }
    const holds = new UsageLimitAccountHolds()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the session lookup, account routing and current quota reading are used.
    const host = {
      store: { getRecord: (id: string) => (id === a.sessionId ? a : b) },
      launchAccountHome: homes.resolveForRecord.bind(homes),
      usageLimitAutoContinue: {
        accountWitness: () => 'same-selection',
        automaticSwitchAdapters: new Map([
          [
            'claude',
            { idle: () => true, after: () => Infinity, terminal: { hostAccount: () => 'b' } }
          ]
        ]),
        accountUsage: async (_provider: string, home: { path: string }) => ({
          scope: home.path,
          account: {
            key: home.path,
            read: () => reading({ usedPercent: 5, resetsAt: SWITCHED + 3600000 }),
            refresh: () => true
          }
        })
      }
    } as unknown as UsageLimitContinueDeps['host']
    expect(await homes.resolveForRecord(a)).toEqual(accounts.homeA)
    expect(await homes.resolveForRecord(a, 'selection')).toEqual(accounts.homeB)
    for (const record of [b, a]) {
      await holds.attribute(record.sessionId, host, raw, SWITCHED)
      expect(holds.movedAndDue(record.sessionId, raw, SWITCHED + 20000)).toBe(false)
    }
    vi.spyOn(cuts, 'usageLimitCutContinuable').mockReturnValue(true)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preview reads saved cuts without starting a session.
    const chats = new SelectedAccountChats({
      deps: { host, sessions: new Map(), now: () => SWITCHED + 20000 },
      holds,
      attempts: new Map(),
      cold: { readUnread: async () => {}, has: () => true, readForSweep: async () => raw },
      activeCut: () => raw,
      available: () => true
    } as unknown as ConstructorParameters<typeof SelectedAccountChats>[0])
    const usage = vi.spyOn(host.usageLimitAutoContinue!, 'accountUsage')
    const room = vi.fn()
    vi.spyOn(support, 'hostCanStartRecord').mockReturnValue(true)
    vi.spyOn(cuts, 'openUsageLimitChats').mockReturnValue([a.sessionId, b.sessionId])
    vi.spyOn(cuts, 'isUsageLimitChatOpen').mockReturnValue(true)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the unavailable quota service ends discovery before a move can run.
    const pick = {
      provider: 'claude',
      current: () => true,
      running: () => true,
      runtime: { parts: { host: { accounts: { usageRateLimits: room } }, orchestration: {} } },
      host: {
        deps: host,
        moveSession: () => undefined,
        usageLimitContinue: { selected: chats },
        reads: { agentStarting: () => false, startWindingDown: () => false }
      }
    } as unknown as AccountPick
    const batch: Batch = { rows: new Map() }
    await discoverChats(pick, batch)
    expect(batch.rows.size).toBe(2)
    for (const inspect of batch.rows.values()) {
      await inspect()
    }
    expect(room).toHaveBeenCalledTimes(1)
    expect(usage).toHaveBeenCalledTimes(1)
    expect(holds.movedAndDue(a.sessionId, raw, SWITCHED + 20000)).toBe(false)
    await holds.attribute(a.sessionId, host, raw, SWITCHED, true)
    expect(holds.movedAndDue(a.sessionId, raw, SWITCHED + 20000)).toBe(true)
    expect(
      selectedMoveTarget(host)({
        record: a,
        provider: 'claude',
        cut: raw,
        binding: holds.attributionBinding(a.sessionId)!
      })
    ).toMatchObject({ kind: 'move', target: { accountId: 'b' } })
  } finally {
    accounts.uninstall()
    vi.restoreAllMocks()
    rmSync(root, { recursive: true, force: true })
  }
})
