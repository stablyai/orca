import * as fs from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { awaitWithinDeadline } from '../../../../shared/concurrency/promise-timeout-fallback'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { completePaneAdoption } from '../../../ipc/pty/pane/complete-pane-adoption'
import { clearProviderPtyState } from '../../../ipc/pty/provider/state-cleanup'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import {
  LEAF_A,
  TAB_ID,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../layout/main-owned-workspace-runtime-fixture'
import { detectTerminalUsageLimit } from './terminal-usage-limit-detect'
import { limitWorker } from './terminal-limit-worker.test-fixture'
import { makePty, makeRow, movedToDone, NOW } from './terminal-usage-limit.test-fixture'
import { TerminalUsageLimit } from './terminal-usage-limit'
import {
  isTerminalPaneAccountsWarm,
  resetTerminalPaneAccountRegistryForTests,
  warmTerminalPaneAccounts
} from '../identity/terminal-pane-account-registry'

function harness(
  count: number,
  warm?: () => Promise<boolean>,
  now = () => NOW,
  agent: 'claude' | 'codex' | 'antigravity' = 'claude',
  worker?: ReturnType<typeof limitWorker>
) {
  let host = 'a'
  const panes = Array.from({ length: count }, (_, i): AutomaticSwitchTerminalPane => ({
    agent,
    pty: makePty(`pty-${i}`),
    paneKey: `t:${i}`,
    session: { key: 'session_id', id: `s-${i}` }
  }))
  const rows = new Map<string, ReturnType<typeof makeRow>>()
  const cooldowns: Record<string, number> = {}
  const accounts = new Map<string, string>()
  const slowFirst = Promise.withResolvers<void>()
  const restarted: string[] = []
  const resumes: [AutomaticSwitchTerminalPane['session'], string | undefined][] = []
  const mover = new AutomaticPaneMover({
    paneRestartDispatchId: worker?.paneRestartDispatchId,
    capturePaneRestartWorker: worker?.capturePaneRestartWorker,
    isSwitchingEnabled: () => worker?.enabled ?? true,
    continuesAfterUsageLimit: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (id, options) => {
      if (count > 1 && id === 'pty-0') {
        await slowFirst.promise
      }
      restarted.push(id)
      resumes.push([options.providerSession, options.followupPrompt])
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
    provider: agent,
    label: agent,
    after: () => 0,
    idle: () => true,
    stateKey: () => 'k',
    switch: switchAccount,
    terminal: {
      agents: [agent],
      resumes: true,
      warm,
      limit: (row, at) => detectTerminalUsageLimit(row, at)?.limit ?? null,
      panes: async () => panes,
      paneForKey: (key) => panes.find((pane) => pane.paneKey === key) ?? null,
      hostAccount: () => host,
      paneAccount: ({ pty }) => accounts.get(pty.ptyId) ?? 'a',
      noteRestarted: (id, account) => accounts.set(id, account!)
    }
  }
  const trigger = new TerminalUsageLimit({
    adapters: () => new Map([[adapter.provider, adapter]]),
    isSwitchingEnabled: () => worker?.enabled ?? true,
    paneMover: () => mover,
    hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
    readHookRow: (key) => rows.get(key) ?? null,
    phaseOf: (key) => (rows.get(key)?.state === 'working' ? 'working' : 'done'),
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
  return {
    stop,
    slowFirst,
    restarted,
    switchAccount,
    cooldowns,
    account,
    trigger,
    adapter,
    rows,
    panes,
    resumes
  }
}

const continued = { outcome: 'moved', continued: true }
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  resetTerminalPaneAccountRegistryForTests()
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

it.each([
  ['claude', 'live', 'idle'],
  ['codex', 'live', 'idle'],
  ['antigravity', 'live', 'idle'],
  ['claude', 'live', 'child'],
  ['codex', 'restored', 'child'],
  ['antigravity', 'restored', 'child'],
  ['claude', 'live', 'new turn'],
  ['codex', 'live', 'worker'],
  ['claude', 'live', 'no account'],
  ['codex', 'live', 'finished'],
  ['codex', 'restored', 'reported'],
  ['codex', 'live', 'disabled'],
  ['codex', 'live', 'loading'],
  ['codex', 'restored', 'unknown'],
  ['codex', 'live', 'reassigned']
] as const)('%s %s limit before pane adoption with %s', async (agent, source, activity) => {
  const { runtime, bindPane } = await setupMainOwnedWorkspace()
  const paneKey = makePaneKey(TAB_ID, LEAF_A)
  const worker = limitWorker(runtime, paneKey, activity)
  const warm = vi.fn(async () => true)
  if (activity === 'loading') {
    warm.mockImplementationOnce(() => new Promise(() => {}))
  }
  const h = harness(1, warm, undefined, agent, worker)
  Object.assign(runtime, { terminalUsageLimit: h.trigger })
  const owner = { tabId: TAB_ID, leafId: LEAF_A, ptyId: 'pty-0' }
  bindPane(TAB_ID, LEAF_A, owner.ptyId)
  const session: NonNullable<AutomaticSwitchTerminalPane['session']> = {
    key: agent === 'antigravity' ? 'conversation_id' : 'session_id',
    id: 'original'
  }
  const row = makeRow({ paneKey, agentType: agent, providerSession: session })
  if (agent === 'codex') {
    row.mainAgent!.failure = { error: 'usage_limit_exceeded', resetsAt: NOW + 3600_000 }
  } else if (agent === 'antigravity') {
    row.mainAgent!.failure = {
      error: 'error',
      message: 'Individual quota reached. Resets in 2h30m0s.'
    }
  }
  h.rows.set(paneKey, row)
  h.adapter.terminal!.paneForKey = (key) => {
    const pty = runtime['getPtyRecordForPaneKey'](key)
    return pty?.ptyId === owner.ptyId ? { agent, paneKey, pty, session } : null
  }
  h.panes[0] = { ...h.panes[0], paneKey, session }
  worker?.prepare(h.adapter, h.panes[0])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adoption only calls spawn on the provider.
  const provider = {
    spawn: async () => ({ id: owner.ptyId, isReattach: true })
  } as unknown as IPtyProvider
  const adopt = () =>
    completePaneAdoption({
      runtime,
      provider,
      owner,
      store: undefined,
      connectionId: null,
      worktreeId: WORKTREE_ID,
      spawnOptions: { cols: 80, rows: 24 }
    })
  const stop = movedToDone({ paneKey })
  try {
    h.trigger.observe(
      source === 'live'
        ? stop
        : { kind: 'seeded', paneKey, workspace: stop.workspace, phase: 'done', at: NOW }
    )
    if (worker) {
      await worker.waiting(h.trigger, row)
    } else {
      expect(await h.trigger.awaitLimitSwitch(paneKey, row.stateStartedAt)).toEqual({
        outcome: 'unmoved'
      })
    }
    if (activity === 'child' || activity === 'new turn') {
      h.rows.set(paneKey, {
        ...row,
        state: 'working',
        stateStartedAt: NOW - 500,
        mainAgent:
          activity === 'child' ? row.mainAgent : { state: 'working', stateStartedAt: NOW - 500 }
      })
      h.trigger.observe({ ...stop, from: 'done', to: 'working', transition: null })
    }
    await adopt()
    expect(runtime['getPtyRecordForPaneKey'](paneKey)?.ptyId).toBe(owner.ptyId)
    if (activity === 'child' || activity === 'new turn') {
      h.rows.set(paneKey, { ...row, stateStartedAt: NOW })
      h.trigger.observe(stop)
    }
    await adopt()
    const canceled = activity === 'new turn'
    const failed = ['no account', 'reassigned', 'finished', 'disabled'].includes(activity)
    expect(await h.trigger.awaitLimitSwitch(paneKey, row.stateStartedAt)).toMatchObject(
      canceled ? { outcome: 'superseded' } : failed ? { outcome: 'unmoved' } : continued
    )
    worker?.check()
    expect(h.switchAccount).toHaveBeenCalledTimes(canceled || activity === 'disabled' ? 0 : 1)
    expect(h.resumes).toEqual(
      canceled || failed ? [] : [[session, NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE]]
    )
  } finally {
    clearProviderPtyState(owner.ptyId, { exitProven: true })
    await runtime.onPtyExit(owner.ptyId, -1)
  }
})
