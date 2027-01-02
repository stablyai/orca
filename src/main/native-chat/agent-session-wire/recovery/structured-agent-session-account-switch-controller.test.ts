import { expect, it } from 'vitest'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { createAccountSwitchController } from './structured-agent-session-account-switch-controller'

it.each([
  ['claude', 'first'],
  ['claude', 'successive'],
  ['claude', 'last'],
  ['opencode2', 'first'],
  ['antigravity', 'same quota'],
  ['opencode2', 'held then failed'],
  ['antigravity', 'late notice'],
  ['antigravity', 'long schedule']
] as const)('%s switch with a resume save (%s)', async (provider, scenario) => {
  const workers = provider === 'claude' ? 10 : 1
  const ids = Array.from({ length: workers }, (_, i) => String(i))
  let now = 1_800_000_000_000
  const cut = {
    turnItemId: 'turn',
    chain: 0,
    fence: 1,
    turnEndedAt: now,
    resetsAt: now + 3_600_000
  }
  const accountHome = {
    variable: provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'XDG_DATA_HOME',
    path: '/A'
  }
  let scheduled = provider === 'antigravity'
  let pass = 0
  const saved = new Set<string>()
  const cursor = (id: string) => {
    const changed = saved.has(id)
    if (provider !== 'antigravity') {
      return changed ? 'new' : 'old'
    }
    return JSON.stringify({
      v: 1,
      auth: 'agy-login',
      model: changed ? 'gemini-flash' : 'gemini-pro'
    })
  }
  const moved: string[] = []
  const released: string[] = []
  const adapter: AutomaticSwitchAdapter = {
    provider: provider === 'opencode2' ? 'opencode' : provider,
    label: provider,
    after: () => 0,
    idle: () => scenario !== 'successive' || pass !== 1,
    stateKey: () => 'A',
    hasOtherAccount: () => true,
    switch: async ({ cuts, isCurrent, commitAtCut }) => {
      if (scenario !== 'successive') {
        saved.add(scenario === 'last' ? ids.at(-1)! : '0')
      }
      if (provider === 'antigravity' && !scheduled) {
        expect(cuts[0].commandsRunning).toBe(true)
      }
      const handled = cuts.filter(isCurrent)
      if (!handled.length) {
        return undefined
      }
      return commitAtCut(handled[0], async () => {
        moved.push(...handled.map((c) => c.id))
        return { ...handled[0], handled, movedTo: 'B' }
      })
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter uses only the switch gates, record store and note writer in this fixture.
  const context = {
    now: () => now,
    sessions: new Set(ids),
    childWorkOpen: () => false,
    serialize: (_id: string, run: () => Promise<unknown>) => run(),
    conversation: async () => ({ journal: { appendItem: async () => {} } }),
    deps: {
      adapter: { usageLimitWork: () => ({ schedule: scheduled, command: !scheduled }) },
      store: {
        hostId: 'local',
        getConversation: () => ({ currentFence: 1 }),
        isSessionTabVisible: () => true,
        getRecord: (id: string) => ({
          provider,
          location: { executionHostId: 'local', workspaceId: 'w', wslDistro: null },
          lease: { runtimeFence: 1 },
          accountHome,
          launchedAccount: { fence: 1, accountHome },
          providerHandleChain: [
            {
              handle: {
                agent: provider,
                transport: provider === 'claude' ? 'claude-sdk' : 'acp',
                nativeId: id,
                resumeCursor: cursor(id)
              }
            }
          ]
        })
      },
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isAccountSwitchingEnabled: () => true,
        isWorkspaceAsleep: () => false,
        automaticSwitchAdapters: new Map([[provider, adapter]])
      }
    }
  } as unknown as StructuredAgentSessionMutationContext
  const controller = createAccountSwitchController(
    context,
    context,
    async () => cut,
    (id) => {
      released.push(id)
    }
  )
  const waits = () =>
    ids.map((id) => {
      controller.holdsEnd(id, cut)
      return controller.awaitSwitch(id, cut.turnItemId)
    })
  const run = async () => {
    pass++
    const sweep = controller.begin(
      () => false,
      () => true
    )!
    ids.forEach((id) => sweep.collect(id, cut))
    if (scenario === 'successive') {
      saved.add(ids[pass])
    }
    await sweep.apply()
  }
  let waiting = scenario === 'late notice' ? [] : waits()
  if (scheduled) {
    await run()
    expect(moved).toEqual([])
    if (scenario === 'late notice') {
      now += 60_000
      await run()
      waiting = waits()
      await Promise.resolve()
      expect(await Promise.race([waiting[0], 'pending'])).toBe('held')
    }
    if (scenario === 'long schedule') {
      now += 59_000
      await run()
      expect(await Promise.race([waiting[0], 'pending'])).toBe('pending')
      now += 1000
      await run()
      expect(await Promise.race([waiting[0], 'pending'])).toBe('held')
      expect(controller.wasSwitched('0', cut)).toBe(false)
      expect(moved).toEqual([])
    }
    scheduled = false
  }
  await run()
  if (scenario === 'successive') {
    expect(released).toEqual([])
    await run()
  }
  expect(moved).toEqual(ids)
  if (scenario === 'held then failed') {
    await controller.releaseSwitched('0', cut, 'blocked')
    now += 60_000
    await controller.releaseSwitched('0', cut, 'blocked')
    expect(await waiting[0]).toBe('held')
    await controller.failSwitched('0', cut, 'failed')
    expect(await controller.awaitSwitch('0', cut.turnItemId)).toBe('stays')
    expect(controller.isMoved('0', cut)).toBe(false)
    expect(released).toEqual(['0', '0'])
    return
  }
  for (const id of moved) {
    expect(controller.isSwitchedPending(id, cut)).toBe(true)
    controller.confirmContinued(id, cut)
  }
  expect(released).toEqual([])
  expect(await Promise.all(waiting)).toEqual(
    ids.map(() => (scenario === 'long schedule' || scenario === 'late notice' ? 'held' : 'moved'))
  )
})

it('does not remember a deferred lease-release check as an unchanged 5-minute skip', async () => {
  let now = 1_800_000_000_000
  const cut = {
    turnItemId: 'turn-defer',
    chain: 0,
    fence: 1,
    turnEndedAt: now,
    resetsAt: now + 3_600_000
  }
  const accountHome = { variable: 'CODEX_HOME', path: '/A' }
  let lease: Record<string, unknown> = { runtimeFence: 1 }
  let attributionOk = true
  let calls = 0
  const moved: string[] = []
  const adapter: AutomaticSwitchAdapter = {
    provider: 'codex',
    label: 'Codex',
    after: () => 0,
    idle: () => true,
    stateKey: () => 'A',
    hasOtherAccount: () => true,
    switch: async ({ cuts, isCurrent, commitAtCut }) => {
      calls += 1
      if (calls === 1) {
        // Dead-agent lease release lands mid-switch: check() returns 'defer', not a permanent 'no'.
        lease = {
          claimStatus: 'released',
          handoffStage: null,
          unreconciled: false,
          runtimeFence: 2,
          deathEvidence: { ownerFence: 1 }
        }
        attributionOk = false
      }
      const handled = cuts.filter(isCurrent)
      if (!handled.length) {
        return undefined
      }
      return commitAtCut(handled[0], async () => {
        moved.push(handled[0].id)
        return { ...handled[0], handled, movedTo: 'B' }
      })
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture exposes only fields read by createAccountSwitchController.
  const context = {
    now: () => now,
    sessions: new Set(['s1']),
    childWorkOpen: () => false,
    serialize: (_id: string, run: () => Promise<unknown>) => run(),
    conversation: async () => ({ journal: { appendItem: async () => {} } }),
    deps: {
      store: {
        hostId: 'local',
        getConversation: () => ({ currentFence: 1 }),
        isSessionTabVisible: () => false,
        isSessionInBackground: () => true,
        getRecord: () => ({
          provider: 'codex',
          location: { executionHostId: 'local', workspaceId: 'w', wslDistro: null },
          lease,
          accountHome,
          launchedAccount: { fence: 1, accountHome },
          providerHandleChain: []
        })
      },
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isAccountSwitchingEnabled: () => true,
        isWorkspaceAsleep: () => false,
        automaticSwitchAdapters: new Map([['codex', adapter]])
      }
    }
  } as unknown as StructuredAgentSessionMutationContext
  const controller = createAccountSwitchController(
    context,
    context,
    async () => cut,
    () => {}
  )
  const runSweep = async () => {
    const sweep = controller.begin(
      () => false,
      () => attributionOk
    )!
    sweep.collect('s1', cut)
    await sweep.apply()
  }

  await runSweep()
  expect(calls).toBe(1)
  expect(moved).toEqual([])

  // 10s later (well under UNCHANGED_SKIP_MS = 5 min), same stamp must retry immediately.
  now += 10_000
  attributionOk = true
  await runSweep()
  expect(calls).toBe(2)
  expect(moved).toEqual(['s1'])
})
