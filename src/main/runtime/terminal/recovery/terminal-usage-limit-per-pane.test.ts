import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { AutomaticPaneHolderStore } from '../../session-lifecycle/projection/automatic-pane-holders'
import {
  createAntigravityAutomaticTerminalAdapter,
  createClaudeAutomaticTerminalAdapter
} from '../../session-lifecycle/projection/automatic-terminal-adapters'
import { createCodexAutomaticTerminalAdapter } from '../../session-lifecycle/projection/codex-automatic-terminal-adapter'
import { awaitWithinDeadline } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  detectAntigravityTerminalUsageLimit,
  detectClaudeTerminalUsageLimit,
  detectCodexTerminalUsageLimit
} from './terminal-usage-limit-detect'
import {
  makeMockRuntime,
  makePty,
  makeRow,
  movedToDone,
  NOW
} from './terminal-usage-limit.test-fixture'
import { TerminalUsageLimit } from './terminal-usage-limit'
import {
  rememberTerminalOnward,
  takeTerminalOnward,
  type PendingTerminalOnward
} from './terminal-usage-limit-onward'
import { createPersistedPaneAccountOps } from '../identity/terminal-pane-account-match'
import {
  isTerminalPaneAccountsWarm,
  resetTerminalPaneAccountRegistryForTests,
  warmTerminalPaneAccounts
} from '../identity/terminal-pane-account-registry'

let paneAccountDir: string | null = null
vi.mock('../../../codex/configuration/homes/codex-home-paths', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, getOrcaUserDataPath: () => paneAccountDir ?? tmpdir() }
})

function harness(count: number, warm?: () => Promise<boolean>, now = () => NOW) {
  let host = 'a'
  const panes = Array.from({ length: count }, (_, i): AutomaticSwitchTerminalPane => ({
    agent: 'claude',
    pty: makePty(`pty-${i}`),
    paneKey: `t:${i}`,
    session: { key: 'session_id', id: `s-${i}` }
  }))
  const rows = new Map<string, ReturnType<typeof makeRow>>()
  const cooldowns: Record<string, number> = {}
  const accounts = new Map<string, string>()
  const slowFirst = Promise.withResolvers<void>()
  const restarted: string[] = []
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    continuesAfterUsageLimit: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (id) => {
      if (count > 1 && id === 'pty-0') {
        await slowFirst.promise
      }
      restarted.push(id)
      const index = panes.findIndex((pane) => pane.pty.ptyId === id)
      const ptyId = `${id}-next`
      panes[index] = { ...panes[index], pty: makePty(ptyId) }
      return { ok: true, ptyId, followupAccepted: Promise.resolve(true) }
    }
  })
  const switchAccount = vi.fn<AutomaticSwitchAdapter['switch']>(async ({ cuts: [cut] }) => {
    cooldowns[host] = NOW + 3600_000
    host = host === 'a' ? 'b' : 'c'
    return { ...cut, movedTo: host }
  })
  const adapter: AutomaticSwitchAdapter = {
    provider: 'claude',
    label: 'Claude',
    after: () => 0,
    idle: () => true,
    stateKey: () => 'k',
    switch: switchAccount,
    terminal: {
      agents: ['claude'],
      resumes: true,
      warm,
      limit: detectClaudeTerminalUsageLimit,
      panes: async () => panes,
      paneForKey: (key) => panes.find((pane) => pane.paneKey === key) ?? null,
      hostAccount: () => host,
      paneAccount: ({ pty }) => accounts.get(pty.ptyId) ?? 'a',
      noteRestarted: (id, account) => accounts.set(id, account!)
    }
  }
  const trigger = new TerminalUsageLimit({
    adapters: () => new Map([['claude', adapter]]),
    isSwitchingEnabled: () => true,
    paneMover: () => mover,
    hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
    readHookRow: (key) => rows.get(key) ?? null,
    phaseOf: () => 'done',
    readCooldowns: () => cooldowns,
    attemptTimeoutMs: 50,
    now
  })
  const stop = (i: number, at = NOW - 1000, failed = true, restored = false) => {
    const { paneKey } = panes[i]
    const row = makeRow({ paneKey, stateStartedAt: at })
    const agent = failed ? row.mainAgent : undefined
    row.mainAgent = { ...agent, state: 'done', stateStartedAt: at }
    rows.set(paneKey, row)
    if (restored) {
      trigger.reconcileHydratedPane(paneKey)
    } else {
      trigger.observe(movedToDone({ paneKey, transition: failed ? 'errored' : 'turn-finished' }))
    }
    return trigger.awaitLimitSwitch(paneKey, at)
  }
  const account = (i: number) => adapter.terminal!.paneAccount(panes[i])
  return { stop, slowFirst, restarted, switchAccount, cooldowns, account }
}

const continued = { outcome: 'moved', continued: true }
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  resetTerminalPaneAccountRegistryForTests()
  if (paneAccountDir) {
    rmSync(paneAccountDir, { recursive: true, force: true })
    paneAccountDir = null
  }
})

it('moves ten limited panes independently, leaves healthy panes on A and handles subsequent limits', async () => {
  const h = harness(12)
  const first = Array.from({ length: 10 }, (_, i) => h.stop(i))
  expect(await Promise.all(first.slice(1))).toEqual(Array.from({ length: 9 }, () => continued))
  expect(h.restarted).toHaveLength(9)
  h.slowFirst.resolve()
  expect(await first[0]).toEqual(continued)
  expect(h.switchAccount).toHaveBeenCalledTimes(1)
  expect([h.account(10), h.stop(11, NOW, false), h.account(11)]).toEqual(['a', null, 'a'])
  expect([await h.stop(1, NOW - 500), h.account(1)]).toEqual([continued, 'c'])
  delete h.cooldowns.a
  expect([await h.stop(10, NOW - 200), h.account(10)]).toEqual([continued, 'c'])
  expect(h.switchAccount).toHaveBeenCalledTimes(2)
})

it.each(['restored', 'live', 'rejected', 'denied snapshot', 'denied journal'])(
  '%s warm-up after timeout',
  async (kind) => {
    vi.useFakeTimers({ now: NOW })
    const read = Promise.withResolvers<string>()
    const denied = kind.startsWith('denied')
    const warm = vi.fn(async () => true).mockImplementationOnce(() => read.promise.then(() => true))
    if (denied) {
      vi.spyOn(fs, 'readFile').mockImplementation((path) =>
        String(path).endsWith(kind === 'denied journal' ? '.jsonl' : '.json')
          ? read.promise
          : Promise.resolve('')
      )
    }
    const h = harness(1, denied ? warmTerminalPaneAccounts : warm, Date.now)
    const result = h.stop(0, NOW - 1000, true, kind === 'restored')
    await vi.advanceTimersByTimeAsync(51)
    expect(await result).toEqual({ outcome: 'unmoved' })
    expect(h.switchAccount).not.toHaveBeenCalled()
    const failed = denied || kind === 'rejected'
    const finishRead = failed
      ? () => read.reject(Object.assign(new Error('denied'), { code: 'EACCES' }))
      : () => read.resolve('')
    finishRead()
    await vi.advanceTimersByTimeAsync(0)
    if (denied) {
      expect(isTerminalPaneAccountsWarm()).toBe(false)
    }
    expect(h.restarted).toEqual(failed ? [] : ['pty-0'])
    expect(h.switchAccount).toHaveBeenCalledTimes(failed ? 0 : 1)
  }
)

it('consumes an already-started rejection at the deadline', async () => {
  const rejected = Promise.reject(new Error('expired'))
  expect(await awaitWithinDeadline(rejected, 0, () => 0)).toEqual({ ok: false })
  await new Promise<void>((resolve) => setImmediate(resolve))
})

it.each(['codex', 'claude', 'antigravity'] as const)(
  'switches a %s pane whose tab changed after its account was persisted',
  async (provider) => {
    paneAccountDir = mkdtempSync(join(tmpdir(), `orca-moved-${provider}-`))
    const leaf = '65d25c4b-e211-4572-ba1d-58df10dbb08f'
    const oldPane = `08246227-92a4-4d56-9b8c-64bde6f3a2cb:${leaf}`
    const newPane = `595d32b9-687a-47b7-b8ef-c0372075dea2:${leaf}`
    const ptyId = `pty-${provider}`
    const incId = `inc-${provider}`
    const session = {
      key: provider === 'antigravity' ? ('conversation_id' as const) : ('session_id' as const),
      id: `sess-${provider}`
    }
    writeFileSync(
      join(paneAccountDir, 'terminal-pane-accounts.json'),
      JSON.stringify({
        version: 1,
        panes: {
          [ptyId]: {
            provider,
            paneKey: oldPane,
            incarnationId: incId,
            launchTokenHash: `tok-${provider}`,
            accountId: 'acct-a',
            sessionId: session.id
          }
        }
      })
    )
    const pty = { ...makePty(ptyId), incarnationId: incId, launchAgent: provider }
    const ptysById = new Map([[ptyId, pty]])
    let hostAccount = 'acct-a'
    const failure =
      provider === 'codex'
        ? { error: 'usage_limit_exceeded', message: 'You have hit your usage limit' }
        : provider === 'antigravity'
          ? { error: 'quota_exhausted', message: 'Quota exceeded for this model' }
          : { error: 'rate_limit', message: "You've hit your limit · resets 8pm (UTC)" }
    const row = makeRow({
      agentType: provider,
      paneKey: newPane,
      providerSession: session,
      mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: NOW - 1000, failure }
    })
    const persistedPaneAccounts = createPersistedPaneAccountOps(
      ptysById,
      (record) => ({ paneKey: record?.ptyId === ptyId ? newPane : null }),
      {
        getHydratedLaunchTokenHashForPaneKey: (key) =>
          key === newPane ? `tok-${provider}` : undefined
      }
    )
    const baseRuntime = makeMockRuntime(pty, {
      ptysById,
      persistedPaneAccounts,
      isReattachedPty: () => true,
      paneOfPty: (record) => ({ paneKey: record?.ptyId === ptyId ? newPane : null }),
      getPtyRecordForPaneKey: (key) => (key === newPane || key === oldPane ? pty : undefined),
      getAgentStatusRowsForPane: (key) => (key === newPane ? [row] : []),
      claudePaneOf: () => ({ pty, session }),
      listClaudePanes: () => [{ pty, session }],
      agyTerminalOf: () => ({ pty, session }),
      snapshotAgyHostPtys: () => [pty],
      store: () => ({ getSettings: () => ({}) })
    })
    const terminal =
      provider === 'codex'
        ? {
            ...createCodexAutomaticTerminalAdapter({
              ...baseRuntime,
              codexPaneAccount: () => null,
              store: () => ({
                getSettings: () => ({
                  codexAccountHistorySharing: 'shared',
                  activeCodexManagedAccountId: hostAccount
                })
              })
            }),
            limit: detectCodexTerminalUsageLimit,
            paneStillMoves: async () => true
          }
        : provider === 'claude'
          ? {
              ...createClaudeAutomaticTerminalAdapter(baseRuntime),
              hostAccount: () => hostAccount,
              limit: detectClaudeTerminalUsageLimit,
              paneStillMoves: async () => true
            }
          : {
              ...createAntigravityAutomaticTerminalAdapter(baseRuntime),
              hostAccount: () => hostAccount,
              limit: detectAntigravityTerminalUsageLimit,
              paneStillMoves: async () => true
            }

    const restarted: string[] = []
    const mover = new AutomaticPaneMover({
      isSwitchingEnabled: () => true,
      continuesAfterUsageLimit: () => true,
      phaseOf: () => 'done',
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: async (id) => {
        restarted.push(id)
        return { ok: true, ptyId: `${id}-next`, followupAccepted: Promise.resolve(true) }
      }
    })
    const switchAccount = vi.fn<AutomaticSwitchAdapter['switch']>(async ({ cuts: [cut] }) => {
      hostAccount = 'acct-b'
      return { ...cut, movedTo: 'acct-b' }
    })
    const adapter: AutomaticSwitchAdapter = {
      provider,
      label: provider,
      after: () => 0,
      idle: () => true,
      stateKey: () => hostAccount,
      switch: switchAccount,
      terminal
    }
    const trigger = new TerminalUsageLimit({
      adapters: () => new Map([[provider, adapter]]),
      isSwitchingEnabled: () => true,
      paneMover: () => mover,
      hostLaunchHome: async () => ({ variable: 'HOME', path: '/tmp/home' }),
      readHookRow: (key) => (key === newPane ? row : null),
      phaseOf: () => 'done',
      readCooldowns: () => ({}),
      now: () => NOW
    })

    trigger.observe(movedToDone({ paneKey: newPane, transition: 'errored' }))
    const outcome = await trigger.awaitLimitSwitch(newPane, row.stateStartedAt)
    expect(outcome).toEqual({ outcome: 'moved', continued: true })
    expect(switchAccount).toHaveBeenCalledTimes(1)
    expect(restarted).toEqual([ptyId])
  }
)

it('preserves onward account walks and holder uniqueness after a pane moves tabs', async () => {
  const leaf = '65d25c4b-e211-4572-ba1d-58df10dbb08f'
  const oldPane = `tab-old:${leaf}`
  const newPane = `tab-new:${leaf}`
  const pending = new Map<string, PendingTerminalOnward>()
  rememberTerminalOnward(
    pending,
    oldPane,
    'codex',
    {
      paneForKey: () => ({
        pty: { ptyId: 'pty-2', incarnationId: 'inc-2' },
        session: { id: 'sess-1' }
      }),
      paneAccount: () => 'acct-b'
    },
    { ptyId: 'pty-1' },
    'acct-a',
    { chain: 0, turnItemId: '1', turnEndedAt: NOW - 2000 }
  )
  const signedOutRow = makeRow({
    agentType: 'codex',
    paneKey: newPane,
    mainAgent: {
      state: 'done',
      outcome: 'failure',
      stateStartedAt: NOW,
      failure: { error: 'unauthorized', message: 'signed out' }
    }
  })
  const onward = takeTerminalOnward(pending, newPane, signedOutRow, {
    provider: 'codex',
    terminal: {}
  })
  expect(onward).toMatchObject({ accountId: 'acct-b', ptyId: 'pty-2', signedOutAt: NOW })
  expect(pending.size).toBe(0)

  // A cached holder snapshot containing a pre-move pane key must not flag the moved pane as shared.
  const holders = new AutomaticPaneHolderStore()
  const pty = { ...makePty('pty-1'), incarnationId: 'inc-1' }
  const session = { key: 'session_id' as const, id: 'sess-shared-check' }
  const oldTarget: AutomaticSwitchTerminalPane = {
    agent: 'codex',
    pty,
    paneKey: oldPane,
    session
  }
  const movedTarget: AutomaticSwitchTerminalPane = {
    agent: 'codex',
    pty,
    paneKey: newPane,
    session
  }
  const terminal = {
    agents: ['codex' as const],
    resumes: true,
    hostAccount: () => 'acct-b',
    paneAccount: () => 'acct-a',
    ptyIds: () => ['pty-1'],
    sessionRowPaneKeys: () => [newPane],
    paneForKey: (key: string) => (key === oldPane || key === newPane ? movedTarget : null),
    panes: async () => [oldTarget]
  }
  await holders.scan('codex', terminal, 'acct-b')
  holders.noteRestarted('codex', 'pty-other', 'pty-1', newPane, session.id)
  expect(await holders.isShared('codex', terminal, movedTarget, 'acct-b')).toBe(false)
})
