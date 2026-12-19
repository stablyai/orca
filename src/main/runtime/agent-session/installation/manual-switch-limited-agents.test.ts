import * as database from '../../orchestration/db/orchestration-db-class'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { createEmptyRateLimitState } from '../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { Store } from '../../../persistence/loading-store/store'
import { HostAccountMutationQueue } from '../../../providers/accounts/host-account-mutation-queue'
import { StructuredAgentSessionUsageLimitContinue } from '../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue'
import { credential, harness } from '../../../antigravity/native-account-test-fixtures'
import * as native from '../../../antigravity/native-account-host'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { selectAntigravityAccount } from '../../rpc/methods/accounts/antigravity-account-select'
import * as backend from '../../rpc/methods/accounts/antigravity-chat-backend'
import {
  getDefaultPersistedState,
  getDefaultSettings
} from '../../../../shared/orca-profiles/constants'
import { STALE_THRESHOLD_MS } from '../../../rate-limits/service/service-types'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { createQueuedMessageTestRig } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  hostTestRestingOptionsRecord,
  HOST_TEST_RESTING_OPTIONS_CREATED_LINKS,
  HOST_TEST_SESSION as SESSION
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { appendUsageLimitedTurn } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import * as registry from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { expect, it, vi } from 'vitest'
import { indexAccountUsageObservations } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { OrcaRuntimeService } from '../../orca-runtime'
import { makePty, makeRow } from '../../terminal/recovery/terminal-usage-limit.test-fixture'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { usageLimitedAgents } from './manual-switch-limited-agents'

const query = { provider: 'codex' as const, accountId: 'b' }
const choice = { provider: 'codex', switchedAt: NOW, usable: () => true, current: () => true }

function setup(auto: boolean) {
  installFakeAppEnvironment({ getPath: () => '/tmp/orca-limited-agent-fixture' })
  const settings = {
    ...getDefaultSettings('/tmp'),
    automaticAccountSwitching: auto,
    activeCodexManagedAccountId: 'b',
    activeCodexManagedAccountIdsByRuntime: { host: 'b', wsl: {} },
    automaticAccountSwitchFloors: { codex: 0 }
  }
  const store = partialRuntimeStore({ getSettings: () => settings })
  const runtime = new OrcaRuntimeService(store)
  vi.spyOn(runtime, 'getExistingOrchestrationDb').mockReturnValue(null)
  const usage = new RateLimitService()
  vi.spyOn(runtime, 'getUsageRateLimits').mockReturnValue(usage)
  vi.spyOn(usage, 'cachedAccountUsage').mockReturnValue(
    indexAccountUsageObservations(
      {
        provider: 'codex',
        status: 'ok',
        error: null,
        updatedAt: Date.now(),
        weekly: null,
        session: { usedPercent: 10, resetsAt: null, windowMinutes: 300, resetDescription: null },
        usageMetadata: { readingAccount: { accountId: 'b', runtime: 'host', wslDistro: null } }
      },
      []
    )
  )
  const switched = runtime.getAutomaticSwitchRuntime()
  const terminal = switched.adapters.get('codex')!.terminal!
  const panes: AutomaticSwitchTerminalPane[] = ['one', 'two', 'wsl', 'unknown', 'busy'].map(
    (id) => ({
      agent: 'codex',
      paneKey: id,
      pty: { ...makePty(id), isWsl: id === 'wsl' },
      session: id === 'unknown' ? null : { key: 'session_id', id }
    })
  )
  terminal.panes = async () => panes
  terminal.paneForKey = (key) => panes.find((p) => p.paneKey === key) ?? null
  terminal.paneAccount = () => 'a'
  terminal.paneStillMoves = () => true
  const sent: string[] = []
  let onRestart: (id: string) => void = () => {}
  const phaseOf = (key: string) => (key === 'busy' ? 'working' : 'done')
  vi.spyOn(runtime.agentTransitions, 'phaseOf').mockImplementation(phaseOf)
  const workers = new Map<string, 'completed' | 'dispatched'>()
  vi.spyOn(runtime.agentTransitions, 'latestRow').mockImplementation((paneKey) =>
    makeRow({
      paneKey,
      orchestration: workers.has(paneKey)
        ? { taskId: 'task', dispatchId: 'dispatch', dispatchStatus: workers.get(paneKey) }
        : undefined,
      agentType: 'codex',
      mainAgent: {
        state: 'done',
        outcome: 'failure',
        stateStartedAt: 100,
        failure: { error: 'usage_limit_exceeded' }
      }
    })
  )
  switched.paneMover = new AutomaticPaneMover({
    isSwitchingEnabled: () => auto,
    phaseOf,
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId, args) => {
      onRestart(ptyId)
      sent.push([ptyId, args.providerSession?.id, args.followupPrompt?.split(' ')[0]].join('/'))
      return { ok: true, ptyId: `${ptyId}-new`, followupAccepted: Promise.resolve(true) }
    }
  })
  settings.automaticAccountSwitchFloors = { codex: 200 }
  return {
    settings,
    runtime,
    sent,
    terminal,
    panes,
    usage,
    workers,
    onMove: (callback: typeof onRestart) => {
      onRestart = callback
    }
  }
}

it('resumes only a checked conversation and leaves the manual floor in place for its siblings', async () => {
  const { settings, runtime, sent } = setup(false)
  const offer = await usageLimitedAgents(runtime, query)
  expect(offer.action).toBe('offer')
  expect(offer.agents.filter((a) => a.eligible).map((a) => a.id)).toEqual(['one', 'two'])
  const choose = () =>
    usageLimitedAgents(runtime, query, {
      switchedAt: offer.switchedAt,
      cutIds: offer.agents.slice(1).map((a) => a.cutId)
    })
  settings.codexShareHistoryAcrossAccounts = false
  await choose()
  expect(sent).toEqual([])
  settings.codexShareHistoryAcrossAccounts = true
  await choose()
  expect(sent).toEqual(['two/two/Continue'])
  expect(settings.automaticAccountSwitchFloors.codex).toBe(200)
  settings.automaticAccountSwitchFloors.codex = 300
  await choose()
  expect(sent).toHaveLength(1)
})

function workerDb(key: string) {
  const db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'restore',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  db.createDispatchContext({
    taskId: db.createTask({ runId: run.id, spec: 'worker' }).id,
    assigneeHandle: 'worker',
    assigneePaneKey: key,
    creator: { kind: 'system' },
    maxDepth: 1
  })
  return db
}

it.each([100, 1000])(
  'waits for cold worker identity and reads it once across %i panes',
  async (n) => {
    const { runtime, terminal, panes } = setup(false)
    const db = workerDb('old:11111111-1111-4111-8111-111111111111')
    const load = vi
      .spyOn(database, 'loadOrchestrationDbClassIfPresent')
      .mockImplementation(async () => {
        await Promise.resolve()
        vi.mocked(runtime.getExistingOrchestrationDb).mockReturnValue(db)
      })
    try {
      const prepare = vi.spyOn(db.db, 'prepare')
      terminal.panes = async () =>
        Array.from({ length: n }, (_, i) => {
          const id = i ? String(i) : 'new:11111111-1111-4111-8111-111111111111'
          return { ...panes[0], paneKey: id, pty: makePty(id), session: { key: 'session_id', id } }
        })
      const result = await usageLimitedAgents(runtime, query)
      expect(result.agents).toHaveLength(n - 1)
      expect(result.excludedOrchestrationWorkerCount).toBe(1)
      expect(runtime.getExistingOrchestrationDb).toHaveBeenCalledTimes(1)
      expect(prepare).toHaveBeenCalledTimes(1)
    } finally {
      load.mockRestore()
      db.close()
    }
  }
)

it('skips a restored worker when the database opens between selected restarts', async () => {
  const { runtime, sent, onMove } = setup(false)
  const offer = await usageLimitedAgents(runtime, query)
  const db = workerDb('two')
  try {
    onMove(() => vi.mocked(runtime.getExistingOrchestrationDb).mockReturnValue(db))
    await usageLimitedAgents(runtime, query, {
      switchedAt: offer.switchedAt,
      cutIds: offer.agents.map((agent) => agent.cutId)
    })
    expect(sent).toEqual(['one/one/Continue'])
  } finally {
    db.close()
  }
})

it('excludes dispatched chat and terminal workers from offers and supports direct chat continuation', async () => {
  let selected = 'a'
  const home = (): AgentSessionAccountHome => ({
    variable: 'CODEX_HOME',
    path: `/homes/${selected}`
  })
  const rig = await createQueuedMessageTestRig({
    restartable: true,
    attach: { accountHome: home() },
    acquiredAccountHome: home,
    accountKey: () => selected,
    now: () => NOW + 1000,
    usageLimitAutoContinue: {
      accountWitness: () => selected,
      isEnabled: () => false,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      manualSwitchAt: () => NOW + 1000
    }
  })
  try {
    const { host, store } = rig
    await vi.waitFor(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    host.deps.launchAccountHome = async () => home()
    await store.setSessionTabVisibility(SESSION, true)
    const { journal } = await host.conversation(SESSION)
    await appendUsageLimitedTurn(journal, {
      fence: store.getRecord(SESSION)!.lease.runtimeFence,
      resetsAt: NOW + 60000
    })
    selected = 'b'
    const rows = await vi.waitFor(async () => {
      const stopped = await host.usageLimitContinue.selected.list('codex', NOW + 1000, () => true)
      expect(stopped.map((row) => row.eligible)).toEqual([true])
      return stopped
    })
    const { runtime, settings, workers } = setup(false)
    const hostRead = vi.spyOn(registry, 'getStructuredAgentSessionHost').mockReturnValue(host)
    try {
      settings.automaticAccountSwitchFloors = { codex: NOW + 1000 }
      workers.set('one', 'dispatched')
      workers.set('two', 'completed')
      workers.set(chatPaneKey(SESSION), 'dispatched')
      const result = await usageLimitedAgents(runtime, query)
      expect(result.excludedOrchestrationWorkerCount).toBe(2)
      expect(result.agents.filter((a) => a.eligible).map((a) => a.id)).toEqual(['two'])
    } finally {
      hostRead.mockRestore()
    }
    await host.usageLimitContinue.selected.enqueue({
      ...choice,
      switchedAt: NOW + 1000,
      cutIds: new Set([rows[0].cutId])
    })
    expect(
      (await journal.reads.pendingSubmissions()).filter((x) => x.origin === 'host')
    ).toHaveLength(1)
  } finally {
    await rig.dispose()
  }
})

it('offers stops from every other account with their own labels', async () => {
  const { runtime, settings } = setup(false)
  settings.managedAccountDisplayNames = { codex: { a: 'Same', c: 'Same' } }
  runtime.getAutomaticSwitchRuntime().adapters.get('codex')!.terminal!.paneAccount = (pane) =>
    pane.paneKey === 'two' ? 'c' : pane.paneKey === 'one' ? 'a' : 'b'
  const result = await usageLimitedAgents(runtime, query)
  expect(result.agents.map((a) => a.spentAccountLabel)).toEqual(['Same (a)', 'Same (c)'])
  expect(result.agents.map((a) => a.spentAccountId)).toEqual(['a', 'c'])
})

it('never offers a stopped terminal sharing a session with a working pane', async () => {
  const { runtime, panes } = setup(false)
  panes[4].session = panes[0].session
  const result = await usageLimitedAgents(runtime, query)
  expect(result.agents.filter((a) => a.eligible).map((a) => a.id)).toEqual(['two'])
})

it('waits for a refreshed successful reading before offering a stale destination', async () => {
  const { runtime, usage } = setup(false)
  const read = usage.cachedAccountUsage('codex', true)
  const entry = [...read.values()][0]
  entry.updatedAt = Date.now() - STALE_THRESHOLD_MS - 1
  let revision = 0
  vi.spyOn(usage, 'cachedUsageRevision').mockImplementation(() => revision)
  const subscribed = vi.spyOn(usage, 'onUsageRevision')
  const offer = usageLimitedAgents(runtime, query)
  expect(subscribed.mock.calls).toHaveLength(1)
  entry.updatedAt = Date.now()
  revision++
  subscribed.mock.calls[0][0]()
  expect((await offer).action).toBe('offer')
})

it.each(['claude', 'codex', 'antigravity'] as const)(
  'runs recovery only on committed %s host picks with silent store writes',
  async (provider) => {
    installFakeAppEnvironment({ getPath: () => '/tmp/orca-limited-agent-fixture' })
    const state = getDefaultPersistedState('/tmp')
    state.settings.automaticAccountSwitching = true
    const store = new Store({ serializedState: JSON.stringify(state) })
    const runtime = new (class extends OrcaRuntimeService {
      protected override snapshotAgyHostPtys = () => [makePty('limited'), makePty('ordinary')]
      protected override agyInFront = async () => true as const
      protected override paneOfPty(pty?: { ptyId: string } | null) {
        return { paneKey: pty?.ptyId ?? null, tabId: null, recordedAtGraphSequence: 0 }
      }
    })(store)
    const usage = new RateLimitService()
    const window = { usedPercent: 10, resetsAt: null, windowMinutes: 300, resetDescription: null }
    const reading = {
      provider,
      status: 'ok' as const,
      error: null,
      updatedAt: Date.now(),
      weekly: null,
      session: window
    }
    const terminal = runtime.getAutomaticSwitchRuntime().adapters.get(provider)!.terminal!
    if (provider === 'claude') {
      terminal.hostAccount = () =>
        store.getSettings().activeClaudeManagedAccountIdsByRuntime?.host ?? null
    }
    const seen: string[] = []
    terminal.panes = async () => {
      seen.push(provider)
      return []
    }
    vi.spyOn(runtime, 'getUsageRateLimits').mockReturnValue(usage)
    if (provider === 'antigravity') {
      const fixture = harness(credential('b'))
      await fixture.service.addCurrentAccount()
      fixture.setNative(credential('a'))
      const { accounts } = await fixture.service.addCurrentAccount()
      const id = accounts.find((a) => a.subject === 'b')!.id
      const account = vi
        .spyOn(native, 'getAntigravityAccountService')
        .mockResolvedValue(fixture.service)
      const route = vi
        .spyOn(backend, 'withAntigravityChatBackend')
        .mockImplementation(async (_runtime, _target, s) => s)
      const target = vi.spyOn(AGY_HOST_SELECTION, 'target').mockReturnValue(id)
      await runtime.syncWindowGraph(0, { tabs: [], leaves: [] })
      const paneKey = 'limited'
      const row = makeRow({
        paneKey,
        agentType: provider,
        model: 'gemini-4-neon-high',
        providerSession: { key: 'conversation_id', id: 'conv' },
        mainAgent: {
          state: 'done',
          outcome: 'failure',
          stateStartedAt: Date.now() - 1000,
          failure: { error: 'error', message: 'Individual quota reached. Resets in 2h30m0s.' }
        }
      })
      vi.spyOn(runtime, 'getAgentStatusRowsForPane').mockImplementation((key) => [
        key === paneKey ? row : { ...row, paneKey: key, mainAgent: undefined }
      ])
      vi.spyOn(runtime.agentTransitions, 'latestRow').mockReturnValue(row)
      vi.spyOn(runtime.agentTransitions, 'phaseOf').mockReturnValue('done')
      const restart = vi
        .spyOn(runtime, 'restartAgentPaneInPlace')
        .mockResolvedValue({ ok: true, ptyId: 'new', followupAccepted: Promise.resolve(true) })
      const session = row.providerSession!
      const pane = { agent: provider, paneKey, pty: makePty(paneKey), session } as const
      terminal.panes = async () => {
        seen.push(provider)
        return [pane]
      }
      terminal.paneForKey = () => pane
      terminal.sessionRowPaneKeys = () => [paneKey]
      terminal.ptyIds = () => ['limited']
      terminal.hostAccount = () => id
      terminal.paneAccount = () => 'old'
      reading.updatedAt = 0
      let revision = 0
      vi.spyOn(usage, 'cachedUsageRevision').mockImplementation(() => revision)
      const subscribed = vi.spyOn(usage, 'onUsageRevision')
      vi.spyOn(usage, 'refreshForAntigravityAccountChange').mockResolvedValue(
        createEmptyRateLimitState()
      )
      vi.spyOn(usage, 'cachedAntigravityAccounts').mockImplementation(() => [
        {
          accountId: id,
          email: null,
          active: true,
          rateLimits: { ...reading, buckets: [{ ...window, name: 'Gemini', id: 'gemini-5h' }] }
        }
      ])
      try {
        await selectAntigravityAccount(
          { target: { runtime: 'host' }, accountId: id, runningSessions: 'restart' },
          runtime
        )
        expect(restart.mock.calls.map(([pty]) => pty)).toEqual(['ordinary'])
        reading.updatedAt = Date.now()
        revision++
        subscribed.mock.calls[0][0]()
        await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(2))
        expect(restart.mock.calls[1][0]).toBe('limited')
        expect(restart.mock.calls[1][1].followupPrompt).toMatch(/^Continue/)
      } finally {
        account.mockRestore()
        route.mockRestore()
        target.mockRestore()
      }
    } else {
      const queue = new HostAccountMutationQueue(provider, store)
      const change = async (host: string) =>
        store.updateSettings(
          provider === 'claude'
            ? { activeClaudeManagedAccountIdsByRuntime: { host, wsl: {} } }
            : { activeCodexManagedAccountIdsByRuntime: { host, wsl: {} } }
        )
      vi.spyOn(usage, 'cachedAccountUsage').mockReturnValue(
        indexAccountUsageObservations(
          {
            ...reading,
            usageMetadata: { readingAccount: { accountId: 'b', runtime: 'host', wslDistro: null } }
          },
          []
        )
      )
      await queue.person(() => change('a'))
      expect(seen).toEqual([])
      await queue.person(() => change('b'), 'select')
    }
    expect(store.getSettings().automaticAccountSwitchFloors?.[provider]).toBeGreaterThan(0)
    await vi.waitFor(() => expect(seen).toEqual([provider]))
  }
)

it.each([100, 1000])(
  'bounds scans and pending cold restarts when a session becomes shared among %i live PTYs',
  async (n) => {
    const { runtime, settings, panes, terminal, usage, sent, onMove } = setup(true)
    vi.spyOn(runtime, 'watchPtyChanges').mockImplementation((listener) => {
      onMove((id) => {
        if (id === '0') {
          byId.set('extra', { ...byId.get('1')!, paneKey: 'extra', pty: makePty('extra') })
          listener('extra')
        }
        byId.set(id, { ...byId.get(id)!, pty: makePty(`${id}-new`) })
        listener(id)
        listener(`${id}-new`)
      })
      return () => {}
    })
    const ids = Array.from({ length: n }, (_, j) => String(j))
    const byId = new Map(
      ids.map((id) => [
        id,
        { ...panes[0], paneKey: id, pty: makePty(id), session: { key: 'session_id' as const, id } }
      ])
    )
    const scan = vi.fn(async () => [...byId.values()])
    terminal.panes = scan
    terminal.paneForKey = (id) => byId.get(id) ?? null
    let visits = 0
    terminal.ptyIds = function* () {
      for (const pane of byId.values()) {
        visits++
        yield pane.pty.ptyId
      }
    }
    settings.codexManagedAccounts = ids.map((id) => ({
      id,
      email: id,
      managedHomePath: id,
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }))
    expect(await usageLimitedAgents(runtime, query)).toMatchObject({
      action: 'continue',
      agents: []
    })
    expect(scan).not.toHaveBeenCalled()
    await usageLimitedAgents(runtime, query, { switchedAt: 200 })
    expect([
      sent.length,
      scan.mock.calls.length,
      visits,
      vi.mocked(usage.cachedAccountUsage).mock.calls.length
    ]).toEqual([n - 1, 2, 2 * n + 1, 1])
    expect(sent).not.toContain('1/1/Continue')

    const { controller, active, readCount } = chatBatch(ids)
    try {
      await controller.selected.enqueue(choice)
      expect([readCount(), active.size]).toEqual([3, 2])
      for (let pass = 2; pass <= 8; pass++) {
        await controller.tick()
        expect(active.size).toBe(Math.min(12, 2 * pass))
      }
    } finally {
      controller.dispose()
    }
  }
)

function chatBatch(ids: string[]) {
  const sends: string[] = []
  const active = new Set<string>()
  const record = (id: string) => ({
    ...hostTestRestingOptionsRecord(id),
    providerHandleChain: HOST_TEST_RESTING_OPTIONS_CREATED_LINKS
  })
  let reads = 0
  const controller = new StructuredAgentSessionUsageLimitContinue({
    sessions: new Map(),
    now: () => NOW,
    agentBusy: (id) => active.has(id),
    hasLiveAgent: () => false,
    serialize: async (_id, run) => run(),
    publish: () => {},
    readLoadedCut: async () => null,
    readUsageLimitCandidates: async () => null,
    readSavedCut: async (id) => {
      reads++
      return {
        turnItemId: id,
        fence: 1,
        chain: 0,
        resetsAt: NOW + 60000,
        turnEndedAt: NOW - 1,
        launchAccount: {
          fence: 1,
          accountId: 'a',
          accountHome: { variable: 'CODEX_HOME', path: '/homes/a' }
        }
      }
    },
    host: {
      logger: { warn: () => {}, error: () => {} },
      launchAccountHome: async () => ({ variable: 'CODEX_HOME', path: '/homes/b' }),
      store: {
        hostId: 'local',
        getRecord: record,
        listVisibleSessionIds: () => ids,
        listBackgroundSessionIds: () => [],
        isSessionTabVisible: () => true,
        isSessionInBackground: () => false,
        cancelUsageLimitContinue: async (id) => record(id),
        clearUsageLimitContinueCancel: async (id) => record(id)
      }
    },
    send: async ({ envelope, beforeRun }) => {
      await beforeRun?.()
      const id = envelope.sessionId
      sends.push(id)
      active.add(id)
      return {
        ok: true,
        replayed: false,
        fence: 1,
        cursor: { epoch: 'test', sequence: 1 },
        value: { clientMessageId: id, queued: { messageId: id, position: 1, state: 'waiting' } }
      }
    }
  })
  return { controller, active, sends, readCount: () => reads }
}

it('drains disjoint selections for one switch exactly once, two per pass', async () => {
  const ids = ['one', 'two', 'three', 'four']
  const { controller, sends } = chatBatch(ids)
  try {
    const selected = controller.selected
    const list = () => selected.list('codex', NOW, choice.current)
    await list()
    const cuts = (await list()).map((row) => row.cutId)
    expect(cuts).toHaveLength(4)
    const pick = (values: string[]) => selected.enqueue({ ...choice, cutIds: new Set(values) })
    await pick(cuts.slice(0, 3))
    expect(sends).toHaveLength(2)
    await pick(cuts.slice(3))
    expect(sends).toHaveLength(4)
    await controller.tick()
    expect(sends.sort()).toEqual(ids.sort())
  } finally {
    controller.dispose()
  }
})
