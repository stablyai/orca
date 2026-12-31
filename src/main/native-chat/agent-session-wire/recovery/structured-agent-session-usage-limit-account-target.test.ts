import { ACCOUNT_SELECTION_METHODS } from '../../../runtime/rpc/methods/accounts/manual-switch-methods'
import type { RpcContext } from '../../../runtime/rpc/core'
import { runUsageLimitContinueSweep } from './structured-agent-session-usage-limit-sweep'
import {
  applyAccountMove,
  chatAccountId,
  type AccountMoveCommand
} from '../../../runtime/agent-session/records/agent-session-account-move'
import * as picks from '../../../runtime/agent-session/installation/manual-switch-selection'
import {
  watchSelectionReceipts,
  manualSwitch
} from '../../../runtime/agent-session/installation/manual-switch-offer'
import {
  HostAccountMutationQueue,
  selectionCommits
} from '../../../providers/accounts/host-account-mutation-queue'
import { deriveAccountQuotaDemand } from '#shared/agent-accounts/next-account-in-order'
import * as support from '../providers/structured-agent-session-provider-support'
import { discoverChats } from '../../../runtime/agent-session/installation/manual-switch-chats'
import type {
  Batch,
  Pick as AccountPick
} from '../../../runtime/agent-session/installation/manual-switch-selection'
import * as cuts from './structured-agent-session-usage-limit-disposition'
import * as rooms from '../../../runtime/agent-session/installation/switch-target-hold'
import { claudeChatSidecar } from '../../../claude/structured/launch/claude-chat-account'
import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import {
  sendUsageLimitContinue,
  type UsageLimitContinueSendCut
} from './structured-agent-session-usage-limit-send'
import { afterEach, assert, expect, it, vi } from 'vitest'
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

afterEach(() => {
  vi.restoreAllMocks()
})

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
        wake: () => {},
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

function keptFixture() {
  const root = mkdtempSync(join(tmpdir(), 'claude-cut-'))
  vi.spyOn(routes, 'manualAccountMovesEnabled').mockImplementation((p) => p === 'claude')
  const accounts = createClaudeAccountRouting().install(root, () => {
    throw new Error('no launch')
  })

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

  return { root, accounts, store, recordFor, homes }
}
it.each(['desktop', 'paired:web', 'mobile', 'stale', 'changed', 'full', 'repicked', 'twice'])(
  'pins a stopped chat through Continue with Keep on for %s',
  async (mode) => {
    const { root, accounts, store, recordFor, homes } = keptFixture()
    try {
      let first = recordFor('first', 'a')
      const other = recordFor('second', 'a')
      const old = { ...recordFor('legacy', 'a'), launchedAccount: undefined }
      const getRecord = (id: string) => (id === 'first' ? first : id === 'legacy' ? old : other)
      const raw = { ...CUT, chain: 0, turnEndedAt: ENDED, resetsAt: SWITCHED + 7200000 }
      let current = true
      let full = mode === 'full' || mode === 'repicked'
      let picked = 'b'
      let accepted = false
      const delivered: unknown[] = []
      const holds = new UsageLimitAccountHolds()
      const attempts = new Map()
      const observed = Promise.withResolvers<void>()
      const terminal = { hostAccount: () => picked }
      const adapter = { idle: () => true, after: () => Infinity, terminal }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: memory-backed session rows implement the same move command as the record store.
      const host = {
        store: {
          getRecord,
          hostId: first.location.executionHostId,
          requireWritableRecord: getRecord,
          listVisibleSessionIds: () => ['first', 'second', 'legacy'],
          listBackgroundSessionIds: () => [],
          isSessionTabVisible: () => true,
          updateRecord: async (id: string, command: AccountMoveCommand, check: () => void) => {
            check()
            first = applyAccountMove(getRecord(id), command)
            return first
          }
        },
        logger: { warn: () => {} },
        launchAccountHome: homes.resolveForRecord.bind(homes),
        usageLimitAutoContinue: {
          isWorkspaceAsleep: () => false,
          manualSwitchAt: () => SWITCHED,
          followsPickedAccount: () => true,
          accountWitness: () => picked,
          automaticSwitchAdapters: new Map([['claude', adapter]]),
          accountUsage: async (_provider: string, home: { path: string }) => ({
            scope: home.path,
            account: {
              key: home.path,
              read: () => reading({ usedPercent: full ? 100 : 5, resetsAt: SWITCHED + 3600000 }),
              refresh: () => true
            }
          })
        }
      } as unknown as UsageLimitContinueDeps['host']
      const deps: UsageLimitContinueDeps = {
        host,
        sessions: new Map([
          ['first', first],
          ['second', other]
        ]),
        now: () => SWITCHED + 20000,
        readLoadedCut: async () => (accepted ? null : raw),
        readSavedCut: async () => null,
        publish: () => {},
        serialize: (_, run) => run(),
        moveTarget: selectedMoveTarget(host),
        send: async (params) => {
          await params.beforeRun?.()
          delivered.push([params.envelope.sessionId, params.targetAccount?.accountId])
          accepted = true
          const clientMessageId = params.envelope.clientOperationId
          return {
            ok: true,
            replayed: false,
            fence: 1,
            cursor: { epoch: 'test', sequence: 1 },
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

      const selected = new SelectedAccountChats({
        deps,
        holds,
        attempts,
        cold,
        available: () => true,
        activeCut: (_, cut) => cut,
        wake: () => observed.resolve(),
        tick: async () => {}
      })
      const sweep = () =>
        runUsageLimitContinueSweep({
          deps,
          holds,
          cold,
          attempts,
          selected,
          restarts: new Map(),
          candidates: ['first'],
          activeCut: (_, cut) => cut,
          noteLimitedCut: () => {},
          continuable: () => mode === 'repicked',
          eligible: (id, cut): cut is UsageLimitContinueSendCut =>
            mode === 'repicked' &&
            (!cuts.waitingForManualContinue(deps, holds, id, cut) ||
              selected.followsPick(id, cut)) &&
            holds.schedulable(id, cut, deps.now()),
          publishScheduled: async () => {}
        })
      vi.spyOn(support, 'hostCanStartRecord').mockReturnValue(true)
      vi.spyOn(rooms, 'selectedAccountRoom').mockResolvedValue(() => !full)

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: capture only the selection, chat reads and serialized account move used by this receipt.
      const pick = {
        provider: 'claude',
        accountId: 'b',
        manualSwitchId: 'switch',
        runtime: {
          parts: {
            host: { accounts: { usageRateLimits: () => ({}) } },
            orchestration: { getExistingOrchestrationDbForReceipts: () => {} }
          }
        },
        current: () => current,
        running: () => true,
        credentials: async () => true,
        adapter,
        host: {
          deps: host,
          serialize: deps.serialize,
          usageLimitContinue: { selected },
          reads: { agentStarting: () => false, startWindingDown: () => false }
        }
      } as unknown as AccountPick
      vi.spyOn(picks, 'capturePick').mockImplementation(() => {
        const next = new AbortController()
        return { ...pick, controller: next, signal: next.signal }
      })
      const queue = new HostAccountMutationQueue('claude', store)
      const batch: Batch = { rows: new Map() }
      await discoverChats(pick, batch)
      expect.soft(batch.unavailable ?? 0).toBe(0)
      const listed = Promise.withResolvers<void>()
      watchSelectionReceipts(pick.runtime, store, async (...args) => {
        await discoverChats(...args)
        if (args[1].pressed) {
          if (mode === 'changed') {
            current = false
          }
          listed.resolve()
        }
      })
      const owner = mode === 'mobile' || mode === 'paired:web' ? mode : 'desktop'
      const method = ACCOUNT_SELECTION_METHODS.find((m) => m.name === 'accounts.selectClaude')!
      const selectClaude = async () => {
        const reply = {}
        selectionCommits.get(store)!(queue, 'b', false, reply)
        return reply
      }
      Object.assign(pick.runtime.parts.host.accounts, { selectClaude })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: transport identity and the account selector are the handler's only dependencies.
      const ctx = {
        runtime: pick.runtime,
        caller:
          owner === 'desktop' ? { kind: 'desktop' } : { kind: 'paired-device', deviceId: 'web' },
        clientKind: owner === 'mobile' ? 'mobile' : 'runtime',
        callerScope:
          owner === 'paired:web' ? { kind: 'runtime-paired', browser: true, grants: [] } : undefined
      } as unknown as RpcContext
      const press = async (turnItemId: string) =>
        method.handler(
          method.params.parse({
            accountId: 'b',
            limitedChat: { sessionId: 'first', turnItemId },
            ...(owner === 'mobile' ? {} : { asksToMove: true, runningSessions: 'ask' })
          }),
          ctx
        )
      const result = await press(mode === 'stale' ? 'old' : raw.turnItemId)
      await listed.promise
      if (mode === 'changed' || mode === 'stale') {
        await manualSwitch(pick.runtime, owner, {
          version: 1,
          accountId: 'b',
          provider: 'claude',
          manualSwitchId: 'switch'
        })
        await sweep()
        expect(chatAccountId(first)).toBe('a')
        expect(delivered).toEqual([])
        return
      }
      await observed.promise
      if (mode === 'twice') {
        await press(raw.turnItemId)
      }
      if (owner !== 'mobile' && !full) {
        expect(
          await manualSwitch(pick.runtime, owner, {
            version: 1,
            accountId: 'b',
            provider: 'claude',
            manualSwitchId: result.manualSwitchId!
          })
        ).toMatchObject({ action: 'offer', count: 1 })
      }
      await sweep()
      if (full) {
        expect(delivered).toEqual([])
        expect(chatAccountId(first)).toBe('b')
        if (mode === 'repicked') {
          // Another hand pick keeps the chat on the account it was just moved to.
          picked = 'c'
          current = false
          const saved = accounts.settings.claudeManagedAccounts!
          accounts.settings.claudeManagedAccounts = [...saved, { ...saved[1], id: 'c' }]
          accounts.settings.activeClaudeManagedAccountIdsByRuntime = {
            host: 'c',
            wsl: {},
            hostPick: { id: 'c', by: 'person', keep: true }
          }
        }
        full = false
        holds.beginPass(deps.now())
        await sweep()
        if (mode === 'repicked') {
          expect(delivered).toEqual([['first', undefined]])
          expect(await homes.resolveForRecord(structuredClone(first))).toEqual(accounts.homeB)
          return
        }
      }
      await sweep()
      expect(delivered).toEqual([['first', 'b']])
      expect(await homes.resolveForRecord(structuredClone(first))).toEqual(accounts.homeB)
      expect(await homes.resolveForRecord(structuredClone(other))).toEqual(accounts.homeA)
    } finally {
      accounts.uninstall()
      rmSync(root, { recursive: true, force: true })
    }
  }
)
it('keeps the limit on its own account while previewing a move to the selected account', async () => {
  const { root, accounts, recordFor, homes } = keptFixture()
  try {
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
    let witness = 'same-selection'
    let saved: typeof raw | 'unreadable' = raw
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the session lookup, account routing and current quota reading are used.
    const host = {
      store: { getRecord: (id: string) => (id === a.sessionId ? a : b) },
      launchAccountHome: homes.resolveForRecord.bind(homes),
      usageLimitAutoContinue: {
        accountWitness: () => witness,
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
      cold: { readUnread: async () => {}, has: () => true, readForSweep: async () => saved },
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
      auto: true,
      provider: 'claude',
      current: () => true,
      running: () => true,
      runtime: { parts: { host: { accounts: { usageRateLimits: room } }, orchestration: {} } },
      host: {
        deps: host,
        moveSession: () => undefined,
        usageLimitContinue: { selected: chats },
        reads: {
          agentStarting: () => false,
          startWindingDown: () => false
        }
      }
    } as unknown as AccountPick
    const batch: Batch = { rows: new Map() }
    await discoverChats(pick, batch)
    expect(batch.rows.size).toBe(2)
    for (const inspect of batch.rows.values()) {
      await inspect()
    }
    expect(holds.movedAndDue(a.sessionId, raw, SWITCHED + 20000)).toBe(false)
    await holds.attribute(a.sessionId, host, raw, SWITCHED, true)
    expect(holds.movedAndDue(a.sessionId, raw, SWITCHED + 20000)).toBe(true)
    // Accepting Move all ends Keep before anything is sent.
    accounts.settings.activeClaudeManagedAccountIdsByRuntime = {
      host: 'b',
      wsl: {},
      hostPick: { id: 'b', by: 'person' }
    }
    expect(
      selectedMoveTarget(host)({
        record: a,
        provider: 'claude',
        cut: raw,
        binding: holds.attributionBinding(a.sessionId)!
      })
    ).toMatchObject({ kind: 'move', target: { accountId: 'b' } })
    vi.spyOn(rooms, 'selectedAccountRoom').mockResolvedValue(() => true)
    room.mockReturnValue({})
    const stopped: Batch = { rows: new Map() }
    usage.mockImplementationOnce(async () => {
      witness = 'a setting saved meanwhile'
      return undefined
    })
    await discoverChats(pick, stopped)
    expect(await stopped.rows.get(a.sessionId)!()).toMatchObject({ live: false })
    saved = 'unreadable'
    await expect(stopped.rows.get(a.sessionId)!()).rejects.toThrow('chat history')
  } finally {
    accounts.uninstall()
    rmSync(root, { recursive: true, force: true })
  }
})

it('keeps its target while only the settings or shell environment around the account change', async () => {
  vi.spyOn(routes, 'manualAccountMovesEnabled').mockReturnValue(true)
  vi.spyOn(cuts, 'isUsageLimitChatOpen').mockReturnValue(true)
  let [witness, selected] = ['before', 'b']
  const accountHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/homes/a' }
  const record = agentSessionRecordFixture({
    sessionId: 'limited',
    provider: 'claude',
    accountHome,
    launchedAccount: { route: 'managed', accountId: 'a', accountHome, fence: CUT.fence }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a chosen target reads only the record, the witness and the selected account.
  const host = {
    store: { getRecord: () => record },
    usageLimitAutoContinue: {
      accountWitness: () => witness,
      automaticSwitchAdapters: new Map([
        ['claude', { idle: () => true, terminal: { hostAccount: () => selected } }]
      ])
    }
  } as unknown as UsageLimitContinueDeps['host']
  const cut = { ...CUT, chain: 0, turnEndedAt: ENDED, resetsAt: SWITCHED }
  const { runtimeFence } = record.lease
  const binding = { witness, runtimeFence, launchFence: CUT.fence }
  const choice = selectedMoveTarget(host)({ record, provider: 'claude', binding, cut })
  assert(choice.kind === 'move')
  witness = 'after'
  expect(choice.target.current()).toBe(true)
  selected = 'c'
  expect(choice.target.current()).toBe(false)
})

it('settles each named chat by its own message and looks up only that chat', async () => {
  const store = {
    getRecord: vi.fn(() => ({ provider: 'claude' })),
    isSessionTabVisible: (id: string) => id !== 'closed',
    isSessionInBackground: () => false,
    listVisibleSessionIds: vi.fn(() => []),
    listBackgroundSessionIds: vi.fn(() => [])
  }
  const wake = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: queueing a named chat reads only its record and whether it is open.
  const chats = new SelectedAccountChats({
    deps: { host: { store } },
    wake
  } as unknown as ConstructorParameters<typeof SelectedAccountChats>[0])
  let current = true
  const selection = {
    provider: 'claude',
    switchedAt: SWITCHED,
    current: () => current,
    usable: () => true
  }
  const ids = Array.from({ length: 300 }, (_, i) => `chat-${i}`)
  const settled: boolean[] = []
  const waits = ids.map((id) => chats.continueOne(id, selection).then((ok) => settled.push(ok)))
  expect(await chats.continueOne('closed', selection)).toBe(false)
  expect(store.getRecord).toHaveBeenCalledTimes(300)
  expect(store.listVisibleSessionIds).not.toHaveBeenCalled()
  expect(wake.mock.calls.map(([id]) => id)).toEqual(ids)
  chats.retain(new Set(ids))
  await Promise.resolve()
  expect(settled).toEqual([])
  current = false
  chats.retain(new Set(ids))
  await Promise.all(waits)
  expect(settled).toEqual(ids.map(() => false))
})
