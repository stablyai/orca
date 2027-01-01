import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  desktopSelection,
  HostAccountMutationQueue,
  selectionCommits
} from '../../../providers/accounts/host-account-mutation-queue'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { makePty, makeRow } from '../../terminal/recovery/terminal-usage-limit.test-fixture'
import * as route from '../launch/structured-agent-account-route'
import { setup } from './manual-switch-limited-agents.test-fixture'
import { usageLimitedAgents } from './manual-switch-limited-agents'
import { chatMoveFailure, paneMoveFailure } from './manual-switch-progress'
import { manualSwitch } from './manual-switch-offer'

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'move-panes-'))
  installFakeAppEnvironment({ getPath: () => home })
  vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 })
  vi.spyOn(route, 'manualAccountMovesEnabled').mockReturnValue(true)
  return () => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    rmSync(home, { recursive: true, force: true })
  }
})

async function question({ settings, runtime }: ReturnType<typeof setup>, count: number) {
  settings.codexManagedAccounts = [
    {
      id: 'b',
      email: 'b@example.test',
      managedHomePath: home,
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }
  ]
  const result = {}
  const queue = new HostAccountMutationQueue('codex', {
    getSettings: () => settings,
    updateSettings: (patch) => Object.assign(settings, patch)
  })
  selectionCommits.get(runtime.parts.host.requireStore())!(queue, 'b', false, result)
  const pick = await desktopSelection(Promise.resolve(result), 'b', 'desktop')
  const params = { provider: 'codex', version: 1, accountId: 'b' } as const
  const offer = await manualSwitch(runtime, 'desktop', {
    ...params,
    manualSwitchId: pick.manualSwitchId!
  })
  expect(offer).toMatchObject({ action: 'offer', count, terminalCount: count })
  if (offer.action !== 'offer') {
    throw new Error('missing offer')
  }
  const answer = () => manualSwitch(runtime, 'desktop', { ...params, offerId: offer.offerId })
  return Object.assign(answer, {
    offer,
    status: () => manualSwitch(runtime, 'desktop', { ...params, statusId: offer.offerId })
  })
}

it('reports both refused restarts after a confirmed terminal batch', async () => {
  const fixture = setup(false)
  fixture.runtime.parts.usageLimits.getAutomaticSwitchRuntime().paneMover = new AutomaticPaneMover({
    isSwitchingEnabled: () => false,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async () => ({ ok: false, reason: 'busy' })
  })
  const answer = await question(fixture, 2)
  expect(await answer()).toEqual({ action: 'admitted' })
  await vi.waitFor(async () =>
    expect(await answer.status()).toEqual({ action: 'progress', done: true, skipped: { busy: 2 } })
  )
})

it('tells a stopped session from one that stayed and one it cannot vouch for', () => {
  const none = { prompt: 'none', reason: null } as const
  const moved = { stage: 'moved', ptyId: 'new', keptOldAccount: false } as const
  const kept = { ...moved, keptOldAccount: true }
  const pane = (...moves: Parameters<typeof paneMoveFailure>) => paneMoveFailure(...moves)
  expect(pane({ ...none, stage: 'untouched', reason: 'timeout' })).toBe('not-moved')
  expect(pane({ ...none, ...kept, reason: 'kept_old_account' })).toBe('not-moved')
  expect(pane({ ...none, stage: 'stop_failed', stillRunning: true })).toBe('not-moved')
  expect(pane({ ...none, stage: 'stopped', reason: 'superseded' })).toBe('stopped')
  expect(pane({ ...none, ...moved, reason: 'agent_exited' })).toBe('stopped')
  expect(pane({ ...none, ...moved, reason: 'agent_not_ready' })).toBe('unconfirmed')
  expect(pane({ ...moved, prompt: 'refused', reason: 'followup_refused' })).toBe('stopped')
  expect(pane({ ...moved, prompt: 'unconfirmed', reason: null })).toBe('unconfirmed')
  expect(pane({ ...none, ...moved })).toBeUndefined()
  const chat = { outcome: 'interrupted-without-resume', reason: 'x' } as const
  expect(chatMoveFailure({ ...chat, exitProven: true })).toBe('stopped')
  expect(chatMoveFailure({ ...chat, exitProven: false })).toBe('unconfirmed')
  expect(chatMoveFailure({ outcome: 'refused', reason: 'x' })).toBe('not-moved')
})

it('reports a terminal whose restart failed after its agent was stopped', async () => {
  const fixture = setup(false)
  const { runtime, panes } = fixture
  runtime.parts.usageLimits.getAutomaticSwitchRuntime().paneMover = new AutomaticPaneMover({
    isSwitchingEnabled: () => false,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId) => {
      panes.splice(
        panes.findIndex(({ pty }) => pty.ptyId === ptyId),
        1
      )
      return { ok: false, reason: 'create_failed' }
    }
  })
  const answer = await question(fixture, 2)
  expect(await answer()).toEqual({ action: 'admitted' })
  await vi.waitFor(async () =>
    expect(await answer.status()).toEqual({
      action: 'progress',
      done: true,
      skipped: { stopped: 2 }
    })
  )
})

it('reports a terminal stopped just before another account was selected', async () => {
  const fixture = setup(false)
  const { runtime, panes, terminal } = fixture
  const leaf = '000000000001'
  panes.splice(0, panes.length, {
    agent: 'codex',
    paneKey: `aaaaaaaa-0000-4000-8000-${leaf}:bbbbbbbb-0000-4000-8000-${leaf}`,
    pty: { ...makePty('one'), incarnationId: 'inc-one' },
    session: { key: 'session_id', id: 'one' }
  })
  vi.mocked(runtime.parts.agents.agentTransitions.phaseOf).mockReturnValue('done')
  vi.mocked(runtime.parts.agents.agentTransitions.latestRow).mockReturnValue(null)
  vi.spyOn(runtime.parts.restarts, 'manualPaneRestartRefusal').mockResolvedValue(null)
  vi.spyOn(runtime.parts.restarts, 'restartAgentPaneInPlace').mockImplementation(
    async (_id, args) => {
      args.manualMove!.stopBegan = true
      panes.length = 0
      terminal.hostAccount = () => 'c'
      return { ok: false, reason: 'create_failed' }
    }
  )
  runtime.parts.usageLimits.getAutomaticSwitchRuntime().paneMover = new AutomaticPaneMover({
    isSwitchingEnabled: () => false,
    phaseOf: () => 'done',
    capturePaneRestartWorker: (pane) => runtime.parts.recovery.capturePaneRestartWorker(pane),
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: runtime.parts.restarts.restartAgentPaneInPlace
  })
  const answer = await question(fixture, 1)
  expect(await answer()).toEqual({ action: 'admitted' })
  await vi.waitFor(async () =>
    expect(await answer.status()).toEqual({
      action: 'progress',
      done: true,
      skipped: { stopped: 1 }
    })
  )
})

it.each([true, false])(
  'discards terminal drafts only with Move all confirmation (%s)',
  async (confirmed) => {
    const fixture = setup(!confirmed)
    const { runtime, sent } = fixture
    vi.spyOn(runtime.parts.input, 'composerHoldsUnsentText').mockImplementation(
      (id) => id === 'one'
    )
    vi.spyOn(runtime.parts.input, 'readUnsentText').mockResolvedValue(true)
    if (confirmed) {
      const answer = await question(fixture, 2)
      expect(await answer()).toEqual({ action: 'admitted' })
      await vi.waitFor(() => expect(sent.sort()).toEqual(['one/one/Continue', 'two/two/Continue']))
    } else {
      await usageLimitedAgents(runtime, { provider: 'codex', accountId: 'b' }, { switchedAt: 200 })
      expect(sent).toEqual([])
      vi.mocked(runtime.parts.input.composerHoldsUnsentText).mockReturnValue(false)
      vi.mocked(runtime.parts.input.readUnsentText).mockResolvedValue(false)
      await usageLimitedAgents(runtime, { provider: 'codex', accountId: 'b' }, { switchedAt: 200 })
      expect(sent).toEqual(['one/one/Continue', 'two/two/Continue'])
    }
  }
)

it.each([1, 2])(
  'shares one retry across both panes after %i failed inventories',
  async (failures) => {
    const fixture = setup(false)
    const { terminal, sent, runtime } = fixture
    const answer = await question(fixture, 2)
    const watch = runtime.parts.records.watchPtyChanges
    let listeners = 0
    vi.spyOn(runtime.parts.records.terminalIdentity, 'watchPtyChanges').mockImplementation(
      (listener) => {
        const off = watch(listener)
        listeners++
        return () => {
          listeners--
          off()
        }
      }
    )
    const list = terminal.panes
    let scans = 0
    terminal.panes = async () => {
      if (++scans <= failures) {
        throw new Error('inventory unavailable')
      }
      return list()
    }
    expect(await answer()).toEqual({ action: 'admitted' })
    expect(await answer()).toEqual({ action: 'none' })
    await vi.waitFor(() => expect({ scans, listeners }).toEqual({ scans: 2, listeners: 0 }))
    expect(sent.sort()).toEqual(failures === 1 ? ['one/one/Continue', 'two/two/Continue'] : [])
  }
)

it.each([
  [false, false],
  [true, true],
  [false, true],
  [true, false]
])(
  'recovers a waiting terminal once with automatic switching %s then %s',
  async (auto, enabled) => {
    const fixture = setup(auto)
    const { runtime, panes } = fixture
    const ids = Array.from({ length: 12 }, (_, i) => String(i))
    panes.length = 0
    for (const id of ids) {
      const leaf = id.padStart(12, '0')
      panes.push({
        agent: 'codex',
        paneKey: `aaaaaaaa-0000-4000-8000-${leaf}:bbbbbbbb-0000-4000-8000-${leaf}`,
        pty: { ...makePty(id), incarnationId: `inc-${id}` },
        session: { key: 'session_id', id }
      })
    }
    const working = new Set([panes[9].paneKey, panes[11].paneKey])
    const phaseOf = (key: string) => (working.has(key) ? ('working' as const) : ('done' as const))
    vi.mocked(runtime.parts.agents.agentTransitions.phaseOf).mockImplementation(phaseOf)
    vi.mocked(runtime.parts.agents.agentTransitions.latestRow).mockReturnValue(null)
    vi.spyOn(runtime.parts.restarts, 'manualPaneRestartRefusal').mockResolvedValue(null)
    const gate = Promise.withResolvers<void>()
    const starts: string[] = []
    const continued: string[] = []
    const followup = Promise.withResolvers<void>()
    const restart: typeof runtime.parts.restarts.restartAgentPaneInPlace = async (id, args) => {
      starts.push(
        `${id}:${args.manualMove ? (args.manualMove.busy ? 'continue' : 'idle') : args.followupPrompt ? 'limit' : 'missing'}`
      )
      await gate.promise
      if (id === '11') {
        panes[11] = { ...panes[11], pty: makePty('new-11') }
        fixture.settings.automaticAccountSwitching = !enabled
        try {
          args.assertBeforeFollowup?.()
          continued.push(id)
        } finally {
          followup.resolve()
        }
      }
      return { ok: true, ptyId: `new-${id}`, followupAccepted: Promise.resolve(true) }
    }
    vi.spyOn(runtime.parts.restarts, 'restartAgentPaneInPlace').mockImplementation(restart)
    runtime.parts.usageLimits.getAutomaticSwitchRuntime().paneMover = new AutomaticPaneMover({
      isSwitchingEnabled: () => fixture.settings.automaticAccountSwitching,
      continuesAfterUsageLimit: () => true,
      phaseOf,
      capturePaneRestartWorker: (pane) => runtime.parts.recovery.capturePaneRestartWorker(pane),
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: restart
    })
    const answer = await question(fixture, 12)
    expect(await answer()).toEqual({ action: 'admitted' })
    await vi.waitFor(() => expect(starts).toHaveLength(2))
    const stoppedAt = Date.now()
    working.clear()
    working.add(panes[10].paneKey)
    vi.mocked(runtime.parts.agents.agentTransitions.latestRow).mockImplementation((key) =>
      key === panes[11].paneKey
        ? makeRow({
            paneKey: key,
            agentType: 'codex',
            mainAgent: {
              state: 'done',
              outcome: 'failure',
              stateStartedAt: stoppedAt,
              failure: { error: 'usage_limit_exceeded' }
            }
          })
        : null
    )
    fixture.terminal.warm = async () => true
    runtime.parts.usageLimits.reconcileHydratedTerminalLimit(panes[11].paneKey)
    fixture.settings.automaticAccountSwitching = enabled
    gate.resolve()
    await vi.waitFor(() => expect(starts).toHaveLength(11))
    await followup.promise
    expect(continued).toEqual(enabled ? [] : ['11'])
    expect(starts).toContain('9:idle')
    expect(starts.some((entry) => entry.startsWith('10:'))).toBe(false)
    expect(starts.filter((entry) => entry.startsWith('11:'))).toEqual(['11:limit'])
    expect(await answer()).toEqual({ action: 'none' })
  }
)

it('interrupts only the terminal turns the question counted and moves later ones when they end', async () => {
  const fixture = setup(false)
  const { runtime, panes } = fixture
  const { agentTransitions } = runtime.parts.agents
  const ids = ['asked', 'later', 'undated', 'began']
  const keys = ids.map(
    (_, i) => `aaaaaaaa-0000-4000-8000-00000000000${i}:bbbbbbbb-0000-4000-8000-00000000000${i}`
  )
  panes.splice(
    0,
    panes.length,
    ...ids.map((id, i) => ({
      agent: 'codex' as const,
      paneKey: keys[i],
      pty: { ...makePty(id), incarnationId: `inc-${id}` },
      session: { key: 'session_id' as const, id }
    }))
  )
  const turns: (number | undefined)[] = [1, 1, undefined, undefined]
  const working = new Set(keys.slice(0, 3))
  const phaseOf = (key: string) => (working.has(key) ? ('working' as const) : ('done' as const))
  vi.mocked(runtime.parts.agents.agentTransitions.phaseOf).mockImplementation(phaseOf)
  vi.mocked(runtime.parts.agents.agentTransitions.latestRow).mockImplementation((paneKey) => ({
    ...makeRow({ paneKey, agentType: 'codex' }),
    turnStartedAt: turns[keys.indexOf(paneKey)]
  }))
  vi.spyOn(runtime.parts.restarts, 'manualPaneRestartRefusal').mockResolvedValue(null)
  const started: string[] = []
  vi.spyOn(runtime.parts.restarts, 'restartAgentPaneInPlace').mockImplementation(async (id) => {
    started.push(id)
    return { ok: true, ptyId: `new-${id}`, followupAccepted: Promise.resolve(true) }
  })
  runtime.parts.usageLimits.getAutomaticSwitchRuntime().paneMover = new AutomaticPaneMover({
    isSwitchingEnabled: () => false,
    phaseOf,
    capturePaneRestartWorker: (pane) => runtime.parts.recovery.capturePaneRestartWorker(pane),
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: runtime.parts.restarts.restartAgentPaneInPlace
  })
  const listeners = new Set<Parameters<typeof agentTransitions.subscribe>[0]>()
  vi.spyOn(agentTransitions, 'subscribe').mockImplementation((listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  })
  const answer = await question(fixture, 4)
  expect(answer.offer).toMatchObject({ workingCount: 2 })
  turns[1] = 2
  turns[3] = 2
  working.add(keys[3])
  expect(await answer()).toEqual({ action: 'admitted' })
  await vi.waitFor(() =>
    expect({ started, waits: listeners.size }).toEqual({ started: ['asked'], waits: 3 })
  )
  expect(await answer.status()).toMatchObject({ done: false, skipped: {} })
  working.clear()
  for (const paneKey of keys) {
    listeners.forEach((listener) =>
      listener({ kind: 'observed', paneKey, workspace: null, phase: 'done', at: Date.now() })
    )
  }
  await vi.waitFor(async () =>
    expect(await answer.status()).toMatchObject({ action: 'progress', done: true })
  )
  expect(started.sort()).toEqual(['asked', 'began', 'later', 'undated'])
  expect(listeners.size).toBe(0)
})

it.each([true, false, 'Claude hooks off'])(
  'excludes shared Claude viewers from offers and moves (private panes: %s)',
  async (mixed) => {
    const { runtime, panes, terminal, settings, sent } = setup(false, 'claude')
    const provider = 'claude'
    const selection = { provider, accountId: 'b' } as const
    settings.activeClaudeManagedAccountIdsByRuntime = { host: 'b', wsl: {} }
    settings.activeClaudeManagedAccountId = 'b'
    settings.claudeManagedAccounts = [
      {
        id: 'b',
        email: 'b@example.test',
        managedAuthPath: home,
        authMethod: 'subscription-oauth',
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      }
    ]
    Object.assign(settings.automaticAccountSwitchFloors, { claude: Date.now() })
    panes.length = 0
    for (const id of mixed ? ['shared', 'own', 'unresolved'] : ['shared']) {
      panes.push({
        agent: provider,
        paneKey: id,
        pty: makePty(id),
        session: { key: 'session_id', id }
      })
    }
    terminal.hostAccount = () => 'b'
    terminal.paneAccount = (pane) => (pane.paneKey === 'unresolved' ? undefined : 'a')
    vi.mocked(runtime.parts.agents.agentTransitions.latestRow).mockImplementation((paneKey) =>
      makeRow({ paneKey, executionHost: paneKey === 'shared' ? 'shared' : undefined })
    )
    const list = await usageLimitedAgents(runtime, selection)
    expect.soft(list.agents.map(({ id, eligible }) => [id, eligible])).toEqual(
      mixed
        ? [
            ['own', true],
            ['unresolved', false]
          ]
        : []
    )
    if (mixed) {
      panes.push(
        { agent: provider, paneKey: 'unused', pty: makePty('unused'), session: null },
        {
          agent: provider,
          paneKey: 'quit',
          pty: makePty('quit'),
          session: { key: 'session_id', id: 'quit' }
        }
      )
      settings.agentStatusHooksEnabled = mixed === 'Claude hooks off'
      if (settings.agentStatusHooksEnabled) {
        settings.agentHookAdmission = { version: 3, phase: 'settled', selectedHookIds: ['codex'] }
      }
      runtime.parts.ptyHost.setPtyController({
        write: () => true,
        kill: () => true,
        getForegroundProcess: async (id) => (id === 'exited' ? 'bash' : 'claude')
      })
      for (const id of ['untracked', 'draft', 'exited', 'target']) {
        const pty = makePty(id)
        pty.launchAgent = provider
        const launched = { ...pty, incarnationId: id }
        panes.push({
          agent: provider,
          paneKey: id,
          pty: launched,
          session: null,
          cannotFollowReason: 'missing_session'
        })
        const facts = runtime.parts.records.terminalRunFacts
        facts.recordSpawnCommit({ id, incarnationId: id })
        facts.recordInput(id, 'driving', 'first')
        if (id !== 'draft') {
          facts.recordInput(id, 'driving', '\r')
          facts.recordInput(id, 'driving', 'unsent')
        }
      }
      terminal.paneAccount = ({ paneKey }) =>
        paneKey === 'target' ? 'b' : paneKey === 'unresolved' ? undefined : 'a'
      terminal.paneStillMoves = (pane) => pane.paneKey !== 'quit'
      vi.mocked(runtime.parts.agents.agentTransitions.latestRow).mockImplementation((paneKey) =>
        makeRow({
          paneKey,
          executionHost: paneKey === 'shared' ? 'shared' : undefined,
          ...(['unused', 'quit'].includes(paneKey) ? { mainAgent: undefined } : {})
        })
      )
    }
    const result = {}
    const queue = new HostAccountMutationQueue(provider, {
      getSettings: () => settings,
      updateSettings: (patch) => Object.assign(settings, patch)
    })
    selectionCommits.get(runtime.parts.host.requireStore())!(queue, 'b', false, result)
    const pick = await desktopSelection(Promise.resolve(result), 'b', 'desktop')
    const params = { ...selection, version: 1 } as const
    const offer = await manualSwitch(runtime, 'desktop', {
      ...params,
      manualSwitchId: pick.manualSwitchId!
    })
    expect
      .soft(offer)
      .toMatchObject(mixed ? { action: 'offer', count: 1, terminalCount: 1 } : { action: 'none' })
    if (offer.action === 'offer') {
      expect(await manualSwitch(runtime, 'desktop', { ...params, offerId: offer.offerId })).toEqual(
        { action: 'admitted' }
      )
      await vi.waitFor(async () =>
        expect(
          await manualSwitch(runtime, 'desktop', { ...params, statusId: offer.offerId })
        ).toMatchObject({ done: true, skipped: { 'not-moved': 2 } })
      )
    }
    expect(sent).toEqual(mixed ? ['own/own/Continue'] : [])
  }
)

it('offers limited terminals without a usage reading but sends nothing without proof of room', async () => {
  const fixture = setup(false)
  vi.mocked(fixture.runtime.parts.host.accounts.usageRateLimits).mockReturnValue(null)
  const answer = await question(fixture, 2)
  expect(await answer()).toEqual({ action: 'admitted' })
  await vi.waitFor(async () => expect(await answer.status()).toMatchObject({ done: true }))
  expect(fixture.sent).toEqual([])
})
