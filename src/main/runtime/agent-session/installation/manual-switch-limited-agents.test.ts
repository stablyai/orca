import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { registerBoundPty } from '../../terminal/layout/bind-first-pane.test-fixture'
import type { OwnedMobileTerminalCreateOptions } from '../../terminal/launch/mobile-terminal-create'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { createRootDispatch } from '../../orchestration/db/root-dispatch-test-fixture'
import { readWorkingTurnAfterSequence } from '../../orchestration/db/worker-presence/worker-presence-store'
import {
  createRuntime,
  PANE_KEY,
  TAB_ID,
  LEAF_ID,
  PTY_ID,
  WORKTREE_ID,
  TERMINAL_HANDLE
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { createEmptyRateLimitState } from '../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { Store } from '../../../persistence/loading-store/store'
import { HostAccountMutationQueue } from '../../../providers/accounts/host-account-mutation-queue'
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
  HOST_TEST_SESSION as SESSION
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { appendUsageLimitedTurn } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import * as registry from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { beforeEach, expect, it, vi } from 'vitest'
import { indexAccountUsageObservations } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { makePty, makeRow } from '../../terminal/recovery/terminal-usage-limit.test-fixture'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { usageLimitedAgents } from './manual-switch-limited-agents'

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'limited-switch-'))
  installFakeAppEnvironment({ getPath: () => home })
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  return () => {
    vi.useRealTimers()
    rmSync(home, { recursive: true, force: true })
  }
})

const query = { provider: 'codex' as const, accountId: 'b' }

const window = { usedPercent: 10, resetsAt: null, windowMinutes: 300, resetDescription: null }
const healthy = { status: 'ok' as const, error: null, weekly: null, session: window }
function observations(provider: 'claude' | 'codex') {
  const readingAccount = { accountId: 'b', runtime: 'host' as const, wslDistro: null }
  const usageMetadata = { readingAccount }
  return indexAccountUsageObservations({ ...healthy, provider, updatedAt: NOW, usageMetadata }, [])
}
function setup(auto: boolean, existing?: OrcaRuntimeService) {
  const settings = {
    ...getDefaultSettings('/tmp'),
    automaticAccountSwitching: auto,
    activeCodexManagedAccountId: 'b',
    activeCodexManagedAccountIdsByRuntime: { host: 'b', wsl: {} },
    automaticAccountSwitchFloors: { codex: 0 }
  }
  const store = partialRuntimeStore({ getSettings: () => settings })
  const runtime = existing ?? new OrcaRuntimeService(store)
  if (existing) {
    vi.spyOn(existing.requireStore(), 'getSettings').mockReturnValue(settings)
  }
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
  const onMove = vi.fn<(id: string) => void>()
  const phaseOf = (key: string) => (key === 'busy' ? 'working' : 'done')
  vi.spyOn(runtime.agentTransitions, 'phaseOf').mockImplementation(phaseOf)
  vi.spyOn(runtime.agentTransitions, 'latestRow').mockImplementation((paneKey) =>
    makeRow({
      paneKey,
      agentType: 'codex',
      mainAgent: {
        state: 'done',
        outcome: 'failure',
        stateStartedAt: 100,
        failure: { error: 'usage_limit_exceeded' }
      }
    })
  )
  if (!existing) {
    switched.paneMover = new AutomaticPaneMover({
      isSwitchingEnabled: () => auto,
      phaseOf,
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: async (ptyId, args, _current, beforeStop) => {
        if (!beforeStop(makePty(ptyId))) {
          return { ok: false, reason: 'busy' }
        }
        onMove(ptyId)
        args.assertBeforeFollowup?.()
        sent.push([ptyId, args.providerSession?.id, args.followupPrompt?.split(' ')[0]].join('/'))
        return { ok: true, ptyId: `${ptyId}-new`, followupAccepted: Promise.resolve(true) }
      }
    })
  }
  settings.automaticAccountSwitchFloors = { codex: 200 }
  return { settings, runtime, sent, terminal, panes, usage, onMove }
}

it('resumes only a checked conversation and leaves the manual floor in place for its siblings', async () => {
  const { settings, runtime, sent } = setup(false)
  const offer = await usageLimitedAgents(runtime, query)
  expect(offer.action).toBe('offer')
  expect(offer.agents.filter((a) => a.eligible).map((a) => a.id)).toEqual(['one', 'two'])
  const unknown = offer.agents.find((a) => a.id === 'unknown')
  expect(unknown?.eligible).toBe(false)
  const cutIds = [offer.agents.find((a) => a.id === 'two')!.cutId, unknown!.cutId]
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

it.each([100, 1000])(
  'discovers, continues, and stops on supersession in O(1) scans across %i panes without an orchestration database',
  async (n) => {
    const { runtime, terminal, panes, sent, onMove, settings } = setup(false)
    const batch: AutomaticSwitchTerminalPane[] = Array.from({ length: n }, (_, i) => {
      const id = String(i)
      return { ...panes[0], paneKey: id, pty: makePty(id), session: { key: 'session_id', id } }
    })
    const scan = vi.fn(async () => batch)
    terminal.panes = scan
    terminal.paneForKey = (key) => batch[Number(key)] ?? null
    const result = await usageLimitedAgents(runtime, query)
    expect(result.agents).toHaveLength(n)
    expect(result.agents.every((a) => a.eligible)).toBe(true)
    expect(scan).toHaveBeenCalledTimes(1)
    const selection = { switchedAt: 200, cutIds: result.agents.map((a) => a.cutId) }
    await usageLimitedAgents(runtime, query, selection)
    expect(sent).toHaveLength(n)
    expect(existsSync(join(home, 'orchestration.db'))).toBe(false)
    const reads = vi.spyOn(runtime.getAutomaticSwitchRuntime(), 'readCooldowns')
    onMove.mockImplementationOnce(() => settings.automaticAccountSwitchFloors.codex++)
    await usageLimitedAgents(runtime, query, selection)
    expect(reads).toHaveBeenCalledTimes(1)
  }
)

it.each([false, true])(
  'includes background chats and resumable terminals when auto-switch is %s while keeping un-resumable panes excluded',
  async (auto) => {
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
      // Tabless background worker chat (no visible tab).
      await store.setSessionTabVisibility(SESSION, false)
      vi.spyOn(store, 'listBackgroundSessionIds').mockReturnValue([SESSION])
      vi.spyOn(store, 'isSessionInBackground').mockImplementation((id) => id === SESSION)
      const { journal } = await host.conversation(SESSION)
      await appendUsageLimitedTurn(journal, {
        fence: store.getRecord(SESSION)!.lease.runtimeFence,
        resetsAt: NOW + 60000
      })
      selected = 'b'
      await vi.waitFor(async () => {
        const stopped = await host.usageLimitContinue.selected.list('codex', NOW + 1000, () => true)
        expect(stopped.map((row) => row.eligible)).toEqual([true])
      })
      const { runtime, settings, sent } = setup(auto)
      const db = new OrchestrationDb(':memory:')
      runtime.setOrchestrationDb(db)
      const chat = createRootDispatch(db, taskFor(db).id, `orca_session_id:${SESSION}`)
      const hostRead = vi.spyOn(registry, 'getStructuredAgentSessionHost').mockReturnValue(host)
      try {
        settings.automaticAccountSwitchFloors = { codex: NOW + 1000 }
        if (!auto) {
          const result = await usageLimitedAgents(runtime, query)
          expect(result.action).toBe('offer')
          expect(result.agents.filter((a) => a.eligible).map((a) => a.id)).toEqual([
            SESSION,
            'one',
            'two'
          ])
          expect(result.agents.find((a) => a.id === 'unknown')?.eligible).toBe(false)
          db.completeDispatch(chat.id)
          createRootDispatch(db, taskFor(db).id, `orca_session_id:${SESSION}`)
          await usageLimitedAgents(runtime, query, {
            switchedAt: result.switchedAt,
            cutIds: [result.agents[0].cutId]
          })
          expect(await journal.reads.pendingSubmissions()).toHaveLength(0)
          const fresh = await usageLimitedAgents(runtime, query)
          const scan = vi.spyOn(runtime.getAutomaticSwitchRuntime().paneMover.holders, 'scan')
          vi.spyOn(host.usageLimitContinue.selected, 'list').mockImplementationOnce(async () => {
            settings.automaticAccountSwitchFloors.codex++
            return []
          })
          await usageLimitedAgents(runtime, query)
          expect(scan).not.toHaveBeenCalled()
          settings.automaticAccountSwitchFloors = { codex: NOW + 1000 }
          await usageLimitedAgents(runtime, query, {
            switchedAt: result.switchedAt,
            cutIds: fresh.agents.map((a) => a.cutId)
          })
        } else {
          await usageLimitedAgents(runtime, query, { switchedAt: NOW + 1000 })
        }
        expect(sent).toEqual(['one/one/Continue', 'two/two/Continue'])
      } finally {
        hostRead.mockRestore()
        db.close()
      }
      const pending = await journal.reads.pendingSubmissions()
      expect(pending.filter((x) => x.origin === 'host')).toHaveLength(1)
    } finally {
      await rig.dispose()
    }
  }
)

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

it.each(['old reading', 'recent reading from before reset'] as const)(
  'continues the picked terminal after the destination refreshes its %s',
  async (scenario) => {
    const { runtime, usage, sent } = setup(false)
    const read = usage.cachedAccountUsage('codex', true)
    const entry = [...read.values()][0]
    entry.updatedAt = scenario === 'old reading' ? NOW - STALE_THRESHOLD_MS - 1 : NOW - 2000
    if (scenario === 'recent reading from before reset') {
      entry.session = { ...window, usedPercent: 100, resetsAt: NOW - 1000 }
    }
    let revision = 0
    vi.spyOn(usage, 'cachedUsageRevision').mockImplementation(() => revision)
    const subscribed = Promise.withResolvers<void>()
    let notify = () => {}
    vi.spyOn(usage, 'onUsageRevision').mockImplementation((listener) => {
      notify = listener
      subscribed.resolve()
      return () => {}
    })
    const pending = usageLimitedAgents(runtime, query)
    await Promise.race([pending, subscribed.promise])
    entry.updatedAt = NOW
    entry.session = window
    revision++
    notify()
    const offer = await pending
    const cutIds = offer.agents.filter((a) => a.id === 'two' && a.eligible).map((a) => a.cutId)
    await usageLimitedAgents(runtime, query, { switchedAt: offer.switchedAt, cutIds })
    expect(sent).toEqual(['two/two/Continue'])
  }
)

it.each([
  ['claude', 'with room'],
  ['codex', 'with room'],
  ['antigravity', 'with room'],
  ['antigravity', 'without room']
] as const)(
  'runs recovery only on committed %s host picks %s with silent store writes',
  async (provider, room) => {
    const state = getDefaultPersistedState('/tmp')
    state.settings.automaticAccountSwitching = true
    const store = new Store({ serializedState: JSON.stringify(state) })
    const runtime = new (class extends OrcaRuntimeService {
      seed() {
        vi.spyOn(this.antigravityPaneMoves, 'isInFront').mockResolvedValue(true)
        for (const id of ['limited', 'ordinary', 'inferred']) {
          this.terminalIdentity.createPty(makePty(id))
        }
      }
      protected override getPtyRecordForPaneKey(key: string) {
        return this.ptysById.get(key) ?? null
      }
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
      const previous = accounts.find((a) => a.subject === 'a')!.id
      await fixture.service.selectAccount(previous)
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
      runtime.noteAntigravityTerminalLaunched(paneKey, previous)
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
      const bucket = { ...window, name: 'Gemini', id: 'gemini-5h' }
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
          rateLimits: { ...reading, buckets: [bucket] }
        }
      ])
      try {
        const { runningSessions } = await selectAntigravityAccount(
          { target: { runtime: 'host' }, accountId: id, runningSessions: 'restart' },
          runtime
        )
        expect(restart.mock.calls.map(([pty]) => pty)).toEqual(['ordinary', 'inferred'])
        expect(runningSessions).toEqual({ restarting: 3, notMoved: 0 })
        reading.updatedAt = NOW
        bucket.usedPercent = room === 'with room' ? 10 : 100
        revision++
        subscribed.mock.calls[0][0]()
        await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(3))
        expect(restart.mock.calls[2][0]).toBe('limited')
        const prompt = restart.mock.calls[2][1].followupPrompt
        expect(prompt?.split(' ')[0]).toBe(room === 'with room' ? 'Continue' : undefined)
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

it.each([100, 1000])('bounds scans when a session becomes shared among %i live PTYs', async (n) => {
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
})

function taskFor(db: OrchestrationDb) {
  const { id } = db.createRun({
    objective: 'pick',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: null
  })
  return db.createTask({ spec: 'work', runId: id })
}

const dispatchScenarios = [
  'stop',
  'direct',
  'missing',
  'reassigned',
  'held',
  'refused',
  'auto-refused',
  'waiting-refused',
  'waiting-accepted',
  'stopped-accepted',
  'closed-refused',
  'spawn-failed',
  'fallback',
  'stop-after-bind',
  'reassign-after-bind'
]
it.each(dispatchScenarios)(
  'keeps dispatch ownership and reports only failed worker continuations during %s',
  async (scenario) => {
    const db = new OrchestrationDb(':memory:')
    try {
      const { runtime } = await createRuntime(db, { launchAgent: 'codex' })
      const auto = scenario === 'auto-refused'
      const { panes } = setup(auto, runtime)
      const processIncarnation = `${PTY_ID}:mailbox-incarnation`
      const session = { key: 'session_id', id: 'one' } as const
      panes.splice(0, panes.length, {
        agent: 'codex',
        paneKey: PANE_KEY,
        pty: runtime['ptysById'].get(PTY_ID)!,
        session
      })
      const start = (paneKey: string, handle: string, process: string) => {
        const taskId = taskFor(db).id
        if (scenario === 'direct') {
          return createRootDispatch(db, taskId, handle, paneKey, undefined, process).id
        }
        const {
          dispatch: { id: dispatchId }
        } = db.createStartingWorkerDispatch({
          taskId,
          creator: { kind: 'system' },
          maxDepth: 10,
          startOptions: { topology: 'current', agent: 'codex' }
        })
        db.prepareStartingWorkerAuthority({
          dispatchId,
          handle,
          paneKey,
          processIncarnation: process,
          worktreeId: WORKTREE_ID,
          setupState: 'not_applicable',
          effects: [],
          terminalOwnership: 'created'
        })
        db.markWorkerDispatchReady(dispatchId)
        if (scenario !== 'missing') {
          db.db
            .prepare(
              'UPDATE worker_terminal_resources SET resume_session = ? WHERE owner_dispatch_id = ?'
            )
            .run(
              JSON.stringify({ agent: 'codex', providerSession: session, connectionId: null }),
              dispatchId
            )
        }
        return dispatchId
      }
      const dispatchId = start(PANE_KEY, TERMINAL_HANDLE, processIncarnation)
      const resume = runtime.restartResume
      const prompts: string[] = []
      const unrelated = scenario === 'held' ? 100 : 0
      let visits = 0
      for (let i = 0; i < unrelated; i++) {
        const pane = `tab_${i}:leaf_${i}`
        const id = start(pane, `term_other_${i}`, `other-${i}:old`)
        const release = resume.holdAcrossPaneRestart(id, pane, `other-${i}:old`, vi.fn())!
        db.onClose(release)
        const worker = resume['held'].get(id)!
        const inPlace = worker.inPlace
        Object.defineProperty(worker, 'inPlace', {
          get() {
            visits++
            return inPlace
          }
        })
      }
      const waiting = scenario.startsWith('waiting-')
      const wait = new AbortController()
      const exits: string[] = []
      const controller = runtime['ptyController']!
      controller.prepareCodexAccountRestart = async ({ beforeStop, stop }) => {
        beforeStop?.()
        await stop()
        return { release: () => {}, keptOldAccount: scenario === 'fallback' }
      }
      controller.stopAndWait = async (id) => {
        exits.push(id)
        await runtime.onPtyExit(id, 0, 'mailbox-incarnation', { hostExitConfirmed: true })
        vi.mocked(runtime.agentTransitions.latestRow).mockReturnValue(null)
        wait.abort()
        return true
      }
      vi.spyOn(runtime['providerSessionHolders'], 'isLiveInAnotherPane').mockResolvedValue(false)
      Object.assign(runtime, {
        resolveTerminalWorkspaceLaunchScope: async () => ({}),
        resolveMobileSessionResumeCommand: async () => ({ command: 'codex resume one' }),
        captureAgentRestartHistorySeed: async () => {
          if (scenario === 'stop') {
            db.beginWorkerStop(dispatchId, runtime.getRuntimeId())
          }
          return { busy: false }
        },
        deliverStartupFollowup: async (
          _handle: string,
          followup: NonNullable<OwnedMobileTerminalCreateOptions['startupFollowup']>
        ) => {
          if (scenario === 'stop-after-bind') {
            db.beginWorkerStop(dispatchId, runtime.getRuntimeId())
            return false
          }
          if (scenario === 'reassign-after-bind') {
            db.completeDispatch(dispatchId)
            start(PANE_KEY, _handle, 'pty-new:inc-new')
            return false
          }
          followup.assertBeforePromptWrite?.()
          if (scenario === 'closed-refused') {
            db.close()
          }
          if (scenario.endsWith('refused')) {
            return false
          }
          prompts.push(followup.prompt)
          return true
        },
        createRuntimeOwnedMobileSessionTerminal: async (
          _home: string,
          _active: boolean,
          _surface: unknown,
          opts: OwnedMobileTerminalCreateOptions
        ) => {
          if (scenario === 'spawn-failed') {
            throw new Error('spawn failed')
          }
          opts.onPtySpawnDispatched?.()
          const ptyId = 'pty-new'
          const incarnationId = 'inc-new'
          const pane = { tabId: TAB_ID, leafId: LEAF_ID }
          registerBoundPty(runtime, ptyId, WORKTREE_ID, null, {
            ...pane,
            incarnationId,
            agentLaunchAuthority: { launchToken: 'launch-new', launchAgent: 'codex' }
          })
          await runtime.syncWindowGraph(1, {
            tabs: [
              {
                tabId: TAB_ID,
                worktreeId: WORKTREE_ID,
                title: 'Codex',
                activeLeafId: LEAF_ID,
                layout: null
              }
            ],
            leaves: [{ ...pane, worktreeId: WORKTREE_ID, paneRuntimeId: 1, ptyId }]
          })
          const terminal = {
            handle: runtime.getTerminalHandleForPaneKey(PANE_KEY)!,
            ptyId,
            incarnationId,
            worktreeId: WORKTREE_ID,
            title: null
          }
          opts.onPtyCreated?.(ptyId, terminal)
          runtime['deliverTerminalStartupFollowup'](
            terminal,
            { startupFollowup: opts.startupFollowup },
            false
          )
          resume.observePaneAgents([{ paneKey: PANE_KEY, sessionId: session.id }])
          return { tab: { status: 'ready', ptyId } }
        }
      })
      expect(resume['held'].size).toBe(unrelated)
      const subjects = () => db.db.prepare('SELECT subject FROM messages ORDER BY sequence').all()
      const limit = 'Worker hit its usage limit'
      const priorSubjects =
        scenario === 'stopped-accepted' ? [{ subject: 'Progress before stop' }] : []
      if (scenario === 'stopped-accepted') {
        const runId = db.getDispatchContextById(dispatchId)!.run_id
        const readRow = vi.mocked(runtime.agentTransitions.latestRow)
        const readLimitedRow = readRow.getMockImplementation()!
        const stops = runtime.terminalWorkerTurnStops
        const change = {
          paneKey: PANE_KEY,
          workspace: { worktreeId: WORKTREE_ID, sshHostId: null }
        }
        const row = { agentType: 'codex' as const, paneKey: PANE_KEY, mainAgent: undefined }
        readRow.mockReturnValue(makeRow({ ...row, state: 'working' }))
        stops.observe({ ...change, kind: 'seeded', phase: 'working', at: 70 })
        db.insertMessage({
          from: TERMINAL_HANDLE,
          to: `run:${runId}`,
          subject: 'Progress before stop',
          type: 'status',
          runId
        })
        expect(readWorkingTurnAfterSequence(db, dispatchId)).toBe(0)
        readRow.mockReturnValue(makeRow({ ...row, state: 'done', interrupted: true }))
        stops.observe({
          ...change,
          kind: 'moved',
          from: 'working',
          to: 'rest',
          at: 80,
          transition: null
        })
        expect(readWorkingTurnAfterSequence(db, dispatchId)).toBe(1)
        readRow.mockImplementation(readLimitedRow)
        stops.observe({
          ...change,
          kind: 'moved',
          from: 'rest',
          to: 'working',
          at: 90,
          transition: 'prompt-submitted'
        })
        expect(readWorkingTurnAfterSequence(db, dispatchId)).toBe(1)
      }
      if (waiting) {
        void runtime['messageWaiters'].wait(`dispatch:${dispatchId}`, { signal: wait.signal })
      }
      await runtime.terminalWorkerTurnStops.reportRestingPane(PANE_KEY, true)
      expect(subjects()).toEqual(waiting ? [] : [...priorSubjects, { subject: limit }])
      const offer = await usageLimitedAgents(runtime, query)
      if (scenario === 'reassigned') {
        db.completeDispatch(dispatchId)
        start(PANE_KEY, TERMINAL_HANDLE, processIncarnation)
      }
      await usageLimitedAgents(runtime, query, {
        switchedAt: 200,
        cutIds: auto ? undefined : offer.agents.map((a) => a.cutId)
      })
      const replaced = !['stop', 'direct', 'missing', 'reassigned'].includes(scenario)
      expect(exits).toEqual(replaced ? [PTY_ID] : [])
      if (scenario === 'closed-refused') {
        expect(db.isClosed).toBe(true)
        return
      }
      const refused = scenario.endsWith('refused') || scenario === 'fallback'
      const extra =
        scenario === 'spawn-failed'
          ? ['Worker exited without reporting']
          : refused && !waiting
            ? [limit]
            : []
      expect(subjects()).toEqual([
        ...priorSubjects,
        ...[limit, ...extra].map((subject) => ({ subject }))
      ])
      expect(offer.agents).toHaveLength(auto || ['direct', 'missing'].includes(scenario) ? 0 : 1)
      expect(visits).toBe(0)
      const accepted = ['held', 'waiting-accepted', 'stopped-accepted'].includes(scenario)
      expect(prompts.map((p) => p.split(' ')[0])).toEqual(accepted ? ['Continue'] : [])
      if (accepted || refused) {
        expect(db.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
        expect(db.getDispatchContextById(dispatchId)?.process_incarnation).toBe('pty-new:inc-new')
      }
      if (!exits.length) {
        await runtime.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', { hostExitConfirmed: true })
      }
      if (scenario === 'stop') {
        expect(db.getWorkerDispatch(dispatchId)?.state).toBe('stopped')
      }
    } finally {
      if (!db.isClosed) {
        db.close()
      }
    }
  }
)
