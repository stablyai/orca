import { hasOrchestrationState } from '../../orchestration/db/orchestration-state-probe'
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
import { beforeEach, expect, it, vi } from 'vitest'
import { indexAccountUsageObservations } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { OrcaRuntimeService } from '../../orca-runtime'
import { makePty, makeRow } from '../../terminal/recovery/terminal-usage-limit.test-fixture'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { usageLimitedAgents } from './manual-switch-limited-agents'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  return () => void vi.useRealTimers()
})

const query = { provider: 'codex' as const, accountId: 'b' }
const choice = { provider: 'codex', switchedAt: NOW, usable: () => true, current: () => true }

const window = { usedPercent: 10, resetsAt: null, windowMinutes: 300, resetDescription: null }
const healthy = { status: 'ok' as const, error: null, weekly: null, session: window }
function observations(provider: 'claude' | 'codex') {
  const readingAccount = { accountId: 'b', runtime: 'host' as const, wslDistro: null }
  const usageMetadata = { readingAccount }
  return indexAccountUsageObservations({ ...healthy, provider, updatedAt: NOW, usageMetadata }, [])
}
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
  vi.spyOn(runtime, 'getExistingOrchestrationDb')
  const usage = new RateLimitService()
  vi.spyOn(runtime, 'getUsageRateLimits').mockReturnValue(usage)
  vi.spyOn(usage, 'cachedAccountUsage').mockReturnValue(observations('codex'))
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
  const prepare = vi.fn<() => void>()
  const onMove = vi.fn<(id: string) => void>()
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
    restartAgentPaneInPlace: async (ptyId, args, _current, beforeStop) => {
      prepare()
      if (!beforeStop(makePty(ptyId))) {
        return { ok: false, reason: 'busy' }
      }
      onMove(ptyId)
      args.assertBeforeFollowup?.()
      sent.push([ptyId, args.providerSession?.id, args.followupPrompt?.split(' ')[0]].join('/'))
      return { ok: true, ptyId: `${ptyId}-new`, followupAccepted: Promise.resolve(true) }
    }
  })
  settings.automaticAccountSwitchFloors = { codex: 200 }
  return { settings, runtime, sent, terminal, panes, usage, workers, onMove, prepare }
}

it('resumes only a checked conversation and leaves the manual floor in place for its siblings', async () => {
  const { settings, runtime, sent } = setup(false)
  const offer = await usageLimitedAgents(runtime, query)
  expect(offer.action).toBe('offer')
  expect(offer.agents.filter((a) => a.eligible).map((a) => a.id)).toEqual(['one', 'two'])
  const cutIds = offer.agents.slice(1).map((a) => a.cutId)
  const choose = () => usageLimitedAgents(runtime, query, { switchedAt: offer.switchedAt, cutIds })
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

function assignWorkers(db: OrchestrationDb, key: string, count = 1) {
  const run = db.createRun({ objective: 'test', coordinatorHandle: null, coordinatorPaneKey: null })
  for (let i = 0; i < count; i++) {
    db.createDispatchContext({
      taskId: db.createTask({ runId: run.id, spec: 'worker' }).id,
      assigneeHandle: `worker-${i}`,
      assigneePaneKey: i ? `other-${i}` : key,
      creator: { kind: 'system' },
      maxDepth: 1
    })
  }
}

it.each([100, 1000])(
  'lists workers once and uses keyed reads for %i manual restarts with as many workers',
  async (n) => {
    const { runtime, terminal, panes, sent, onMove, settings } = setup(false)
    const db = new OrchestrationDb(':memory:')
    assignWorkers(db, 'old:11111111-1111-4111-8111-111111111111', n)
    const load = vi
      .spyOn(database, 'loadOrchestrationDbClassIfPresent')
      .mockImplementation(async () => {
        await Promise.resolve()
        runtime['_orchestrationDb'] = db
        vi.mocked(runtime.getExistingOrchestrationDb).mockReturnValue(db)
      })
    try {
      const prepare = vi.spyOn(db.db, 'prepare')
      const batch: AutomaticSwitchTerminalPane[] = Array.from({ length: n + 1 }, (_, i) => {
        const id = i ? String(i) : 'new:11111111-1111-4111-8111-111111111111'
        return { ...panes[0], paneKey: id, pty: makePty(id), session: { key: 'session_id', id } }
      })
      terminal.panes = async () => batch
      terminal.paneForKey = (key) => batch[Number(key)]
      const result = await usageLimitedAgents(runtime, query)
      expect(result.agents).toHaveLength(n)
      expect(result.excludedOrchestrationWorkerCount).toBe(1)
      expect(runtime.getExistingOrchestrationDb).toHaveBeenCalledTimes(1)
      expect(prepare).toHaveBeenCalledTimes(1)
      prepare.mockClear()
      const selection = { switchedAt: 200, cutIds: result.agents.map((a) => a.cutId) }
      await usageLimitedAgents(runtime, query, selection)
      expect(sent).toHaveLength(n)
      expect(prepare.mock.calls.length).toBeGreaterThanOrEqual(n)
      expect(prepare.mock.calls.length).toBeLessThanOrEqual(5 * n)
      expect(prepare.mock.calls.every(([sql]) => sql.includes('LIMIT 1'))).toBe(true)
      const reads = vi.spyOn(runtime.getAutomaticSwitchRuntime(), 'readCooldowns')
      onMove.mockImplementationOnce(() => settings.automaticAccountSwitchFloors.codex++)
      await usageLimitedAgents(runtime, query, selection)
      expect(reads).toHaveBeenCalledTimes(1)
    } finally {
      load.mockRestore()
      db.close()
    }
  }
)

it.each(['before stop', 'before prompt', 'between restarts'])(
  'skips a worker assigned %s',
  async (when) => {
    const { runtime, sent, prepare, onMove } = setup(false)
    const key = when === 'between restarts' ? 'two' : 'one'
    const offer = await usageLimitedAgents(runtime, query)
    const db = new OrchestrationDb(':memory:')
    expect(hasOrchestrationState(db)).toBe(false)
    runtime['_orchestrationDb'] = when === 'between restarts' ? db : null
    const sql = vi.spyOn(db.db, 'prepare')
    try {
      const boundary = when === 'before stop' ? prepare : onMove
      boundary.mockImplementationOnce(() => {
        runtime['_orchestrationDb'] = db
        assignWorkers(db, key)
      })
      await usageLimitedAgents(runtime, query, {
        switchedAt: offer.switchedAt,
        cutIds: offer.agents.map((agent) => agent.cutId)
      })
      expect(sql.mock.calls.some(([query]) => query.includes('sqlite_master'))).toBe(false)
      expect(onMove.mock.calls.flat().includes('one')).toBe(when !== 'before stop')
      expect(sent).toEqual(key === 'one' ? ['two/two/Continue'] : ['one/one/Continue'])
    } finally {
      db.close()
    }
  }
)

it('excludes dispatched chat and terminal workers from offers and supports direct chat continuation', async () => {
  let selected = 'a'
  const home = () => ({ variable: 'CODEX_HOME' as const, path: `/homes/${selected}` })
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
      const scan = vi.spyOn(runtime.getAutomaticSwitchRuntime().paneMover.holders, 'scan')
      vi.mocked(runtime.getExistingOrchestrationDb).mockClear()
      vi.spyOn(host.usageLimitContinue.selected, 'list').mockImplementationOnce(async () => {
        settings.automaticAccountSwitchFloors.codex++
        return []
      })
      await usageLimitedAgents(runtime, query)
      expect(scan).not.toHaveBeenCalled()
      expect(runtime.getExistingOrchestrationDb).not.toHaveBeenCalled()
      expect(result.agents.filter((a) => a.eligible).map((a) => a.id)).toEqual(['two'])
    } finally {
      hostRead.mockRestore()
    }
    await host.usageLimitContinue.selected.enqueue({
      ...choice,
      switchedAt: NOW + 1000,
      cutIds: new Set([rows[0].cutId])
    })
    const pending = await journal.reads.pendingSubmissions()
    expect(pending.filter((x) => x.origin === 'host')).toHaveLength(1)
  } finally {
    await rig.dispose()
  }
})

it('offers stops from every other account with their own labels', async () => {
  const { runtime, settings, terminal } = setup(false)
  settings.managedAccountDisplayNames = { codex: { a: 'Same', c: 'Same' } }
  terminal.paneAccount = (pane) =>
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
  entry.updatedAt = NOW - STALE_THRESHOLD_MS - 1
  let revision = 0
  vi.spyOn(usage, 'cachedUsageRevision').mockImplementation(() => revision)
  const subscribed = vi.spyOn(usage, 'onUsageRevision')
  const offer = usageLimitedAgents(runtime, query)
  expect(subscribed.mock.calls).toHaveLength(1)
  entry.updatedAt = NOW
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
      seed() {
        for (const id of ['limited', 'ordinary', 'inferred']) {
          this.terminalIdentity.createPty(makePty(id))
        }
      }
      protected override getPtyRecordForPaneKey(key: string) {
        return this.ptysById.get(key) ?? null
      }
      protected override agyInFront = async () => true as const
      protected override paneOfPty(pty?: { ptyId: string } | null) {
        return { paneKey: pty?.ptyId ?? null, tabId: null, recordedAtGraphSequence: 0 }
      }
    })(store)
    const usage = new RateLimitService()
    const terminal = runtime.getAutomaticSwitchRuntime().adapters.get(provider)!.terminal!
    if (provider === 'claude') {
      terminal.hostAccount = () =>
        store.getSettings().activeClaudeManagedAccountIdsByRuntime?.host ?? null
    }
    const seen = vi.spyOn(terminal, 'panes')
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
      runtime.seed()
      runtime.noteAntigravityTerminalLaunched(paneKey, accounts.find((a) => a.subject === 'a')!.id)
      const row = makeRow({
        paneKey,
        agentType: provider,
        model: 'gemini-4-neon-high',
        providerSession: { key: 'conversation_id', id: paneKey },
        mainAgent: {
          state: 'done',
          outcome: 'failure',
          stateStartedAt: NOW - 1000,
          failure: { error: 'error', message: 'Individual quota reached. Resets in 2h30m0s.' }
        }
      })
      vi.spyOn(runtime, 'getAgentStatusRowsForPane').mockImplementation((key) => [
        {
          ...row,
          paneKey: key,
          providerSession: { key: 'conversation_id', id: key },
          mainAgent: key === 'ordinary' ? undefined : row.mainAgent
        }
      ])
      vi.spyOn(runtime.agentTransitions, 'latestRow').mockImplementation(
        (key) => runtime.getAgentStatusRowsForPane(key)[0]
      )
      vi.spyOn(runtime.agentTransitions, 'phaseOf').mockReturnValue('done')
      const restart = vi
        .spyOn(runtime, 'restartAgentPaneInPlace')
        .mockResolvedValue({ ok: true, ptyId: 'new', followupAccepted: Promise.resolve(true) })
      terminal.hostAccount = () => id
      const reading = { ...healthy, provider, updatedAt: 0 }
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
        expect(restart.mock.calls.map(([pty]) => pty)).toEqual(['ordinary', 'inferred'])
        reading.updatedAt = NOW
        revision++
        subscribed.mock.calls[0][0]()
        await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(3))
        expect(restart.mock.calls[2][0]).toBe('limited')
        expect(restart.mock.calls[2][1].followupPrompt).toMatch(/^Continue/)
      } finally {
        account.mockRestore()
        route.mockRestore()
        target.mockRestore()
      }
    } else {
      seen.mockResolvedValue([])
      const queue = new HostAccountMutationQueue(provider, store)
      const change = async (host: string) =>
        store.updateSettings(
          provider === 'claude'
            ? { activeClaudeManagedAccountIdsByRuntime: { host, wsl: {} } }
            : { activeCodexManagedAccountIdsByRuntime: { host, wsl: {} } }
        )
      vi.spyOn(usage, 'cachedAccountUsage').mockReturnValue(observations(provider))
      await queue.person(() => change('a'))
      expect(seen).not.toHaveBeenCalled()
      await queue.person(() => change('b'), 'select')
    }
    expect(store.getSettings().automaticAccountSwitchFloors?.[provider]).toBeGreaterThan(0)
    await vi.waitFor(() => expect(seen).toHaveBeenCalledTimes(1))
  }
)

it.each([100, 1000])(
  'bounds scans and pending cold restarts when a session becomes shared among %i live PTYs',
  async (n) => {
    const { runtime, settings, panes, terminal, usage, sent, onMove } = setup(true)
    vi.spyOn(runtime, 'watchPtyChanges').mockImplementation((listener) => {
      onMove.mockImplementation((id) => {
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
    const result = await usageLimitedAgents(runtime, query)
    expect(result).toMatchObject({ action: 'continue', agents: [] })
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

function chatBatch(ids: string[], defer = new Set<string>()) {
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
      const accountHome = { variable: 'CODEX_HOME' as const, path: '/homes/a' }
      return {
        turnItemId: id,
        fence: 1,
        chain: 0,
        resetsAt: NOW + 60000,
        turnEndedAt: NOW - 1,
        launchAccount: { fence: 1, accountId: 'a', accountHome }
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
    send: async ({ envelope: { sessionId: id }, beforeRun }) => {
      if (defer.has(id)) {
        active.add(id)
      }
      await beforeRun?.()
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

it('drains untouched selections first and retries busy chats when room returns', async () => {
  const ids = ['one', 'two', 'three', 'four']
  const defer = new Set(ids.slice(0, 2))
  const { controller, sends, active } = chatBatch([...ids, 'max'], defer)
  try {
    const selected = controller.selected
    const list = () => selected.list('codex', NOW, choice.current)
    await list()
    const cuts = (await list()).map((row) => row.cutId)
    controller['attempts'].set('max', { identity: cuts[4].replace('max:', ''), count: 5, at: 0 })
    expect((await list()).map((row) => row.id)).toEqual(ids)
    let room = true
    await selected.enqueue({ ...choice, cutIds: new Set(cuts.slice(0, 3)), usable: () => room })
    expect(active.size).toBe(2)
    active.clear()
    await selected.enqueue({ ...choice, cutIds: new Set(cuts.slice(3)) })
    expect(sends).toEqual(['three', 'four'])
    defer.clear()
    active.clear()
    room = false
    await controller.tick()
    expect(sends).toEqual(['three', 'four'])
    room = true
    await controller.tick()
    expect(selected['pending'].has('max')).toBe(false)
    expect(sends.sort()).toEqual(ids.sort())
  } finally {
    controller.dispose()
  }
})
