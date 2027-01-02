import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { AGY_HOST_SELECTION } from '../../../antigravity/accounts/agy-account-selection'
import {
  MANAGED_ACCOUNT_LANES,
  switchAccountAfterLimit
} from '../../../providers/accounts/automatic-account-switch'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import { HostAccountMutationQueue } from '../../../providers/accounts/host-account-mutation-queue'
import { usageLimitAutoContinueSwitchDeps } from '../../../runtime/agent-session/installation/usage-limit-account-usage'
import type * as telemetryClient from '../../../telemetry/client'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { createAccountSwitchController } from './structured-agent-session-account-switch-controller'
import {
  createCodexBackupResetRateLimits,
  createCodexHostSwitchAdapter,
  createPauseSweepRig,
  runSweeps
} from './structured-agent-session-account-switch-pause.test-fixture'

const tracked = vi.hoisted((): { event: string; props: Record<string, unknown> }[] => [])
vi.mock('../../../telemetry/client', async (orig) => ({
  ...(await orig<typeof telemetryClient>()),
  track: (event: string, props: Record<string, unknown>) => tracked.push({ event, props })
}))

afterEach(() => {
  vi.useRealTimers()
  tracked.length = 0
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
})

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

const selectCodex = (
  rig: ReturnType<typeof createPauseSweepRig>,
  id: string
): { activeAccountId: string } => {
  rig.applySettings({
    activeCodexManagedAccountId: id,
    activeCodexManagedAccountIdsByRuntime: { host: id, wsl: {} }
  })
  return { activeAccountId: id }
}

const codexSwitchDeps = (
  rig: ReturnType<typeof createPauseSweepRig>,
  select: Parameters<typeof switchAccountAfterLimit>[1]['select'],
  canPrepare = () => true
) => ({
  lane: MANAGED_ACCOUNT_LANES.codex,
  settings: rig.settings,
  saveState: rig.applySettings,
  rateLimits: null,
  launchEnv: () => ({}),
  launchHome: async () => rig.home,
  transcript: async () => undefined,
  canPrepare,
  select,
  now: rig.now
})

it('pauses failed and timed-out switches for 60s across real settings saves, settles verdicts, and continues on recovery', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-switch-pause-'))
  installFakeAppEnvironment({ getPath: () => root })
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  let failSelect = true
  const codex = createPauseSweepRig(
    'codex',
    (request) =>
      switchAccountAfterLimit(
        { ...request, provider: 'codex' },
        codexSwitchDeps(codex, async (id, beforeCommit) => {
          beforeCommit(() => true)
          if (failSelect) {
            throw new Error('select failed')
          }
          return selectCodex(codex, id)
        })
      ),
    { root }
  )
  codex.controller.holdsEnd('s1', codex.cut)
  const verdict = codex.controller.awaitSwitch('s1', codex.cut.turnItemId)
  await runSweeps(codex, 30)
  expect(codex.tries()).toBe(5)
  expect(codex.warnings.filter((m) => m === 'automatic account switch failed')).toHaveLength(5)
  expect(await Promise.race([verdict, 'pending'])).toBe('stays')
  expect(
    tracked.filter((e) => e.event === 'automatic_account_switch_attempt').map((e) => e.props)
  ).toEqual([
    expect.objectContaining({
      provider: 'codex',
      outcome: 'failed',
      reason: 'switch_failed',
      failure_class: 'threw'
    })
  ])

  failSelect = false
  codex.advance(10_000)
  await codex.sweep()
  expect(codex.tries()).toBe(6)
  expect(codex.settings().activeCodexManagedAccountId).toBe('b')
  expect(codex.continued).toEqual(['s1'])
  expect(await codex.controller.awaitSwitch('s1', codex.cut.turnItemId)).toBe('moved')

  for (const reason of ['timeout', 'person_or_newer_work'] as const) {
    tracked.length = 0
    const stopRig = createPauseSweepRig('claude', async (request) => {
      if (reason === 'timeout') {
        stopRig.applySettings({
          accountCooldowns: { claude: { 'v1:host:a:w': stopRig.now() + 3_600_000 } }
        })
      }
      return request.stop?.(reason)
    })
    stopRig.controller.holdsEnd('s1', stopRig.cut)
    const stopVerdict = stopRig.controller.awaitSwitch('s1', stopRig.cut.turnItemId)
    await runSweeps(stopRig, 30)
    expect(stopRig.tries()).toBe(5)
    expect(await Promise.race([stopVerdict, 'pending'])).toBe('stays')
    if (reason === 'timeout') {
      expect(
        tracked.filter((e) => e.event === 'automatic_account_switch_attempt').map((e) => e.props)
      ).toEqual([expect.objectContaining({ provider: 'claude', outcome: 'failed', reason })])
    }
  }
})

it('retries on the next sweep after a real change during a failed try or after waiting on another switch', async () => {
  let mode: 'unpause-during' | 'clear-cooldown-during' | 'idle' = 'unpause-during'
  const codex = createPauseSweepRig('codex', async () => {
    if (mode === 'unpause-during') {
      codex.applySettings({ pausedAccounts: { codex: [] } })
      mode = 'clear-cooldown-during'
    } else if (mode === 'clear-cooldown-during') {
      codex.applySettings({
        accountCooldowns: { codex: { 'v1:host:a:w': codex.now() + 3_600_000 } }
      })
      mode = 'idle'
    }
    throw new Error('transient')
  })
  codex.applySettings({
    pausedAccounts: { codex: ['b'] },
    accountCooldowns: { codex: { 'v1:host:b:w': codex.now() + 3_600_000 } }
  })
  await runSweeps(codex, 4)
  expect(codex.tries()).toBe(3)

  // Antigravity: accountOrder change during try breaks pause; signedOutAt/driftingAccountIds does not.
  let agyFailCount = 0
  const agy = createPauseSweepRig('antigravity', async () => {
    agyFailCount += 1
    const base = {
      selectedAccountId: 'a',
      accountOrder: ['b', 'a'],
      accounts: ['a', 'b'].map((id) => ({
        id,
        email: `${id}@example.test`,
        updatedAt: agyFailCount === 1 ? agy.now() : agy.now() - 10_000,
        ...(agyFailCount > 1 && id === 'a' ? { signedOutAt: agy.now() } : {})
      }))
    }
    AGY_HOST_SELECTION.note(agyFailCount === 1 ? base : { ...base, driftingAccountIds: ['a'] })
    throw new Error('agy write refused')
  })
  await runSweeps(agy, 3)
  expect(agy.tries()).toBe(2)

  // A chat that only waited for another switch is not held for 60s or 300s.
  let waiting = true
  const waiter = createPauseSweepRig('codex', async (request) => {
    if (waiting) {
      waiting = false
      waiter.applySettings({
        accountCooldowns: { codex: { 'v1:host:a:w': waiter.now() + 3_600_000 } }
      })
      return request.stop?.('waiting')
    }
    selectCodex(waiter, 'b')
    return { ...request.cuts[0], handled: request.cuts, movedTo: 'b' }
  })
  await runSweeps(waiter, 2)
  expect(waiter.tries()).toBe(2)
  expect(waiter.continued).toEqual(['s1'])
  expect(await waiter.controller.awaitSwitch('s1', waiter.cut.turnItemId)).toBe('moved')
})

it('gives one more try at 10s after an ordinary no-room result writes source cooldown', async () => {
  let backupHasRoom = false
  const rig = createPauseSweepRig('codex', async (request) => {
    rig.applySettings({
      accountCooldowns: { codex: { 'v1:host:a:w': rig.now() + 3_600_000 } }
    })
    if (!backupHasRoom) {
      return { reasons: [{ cut: request.cuts[0], reason: 'all-cooling-down' }] }
    }
    selectCodex(rig, 'b')
    return { ...request.cuts[0], handled: request.cuts, movedTo: 'b' }
  })
  await rig.sweep()
  expect(rig.tries()).toBe(1)
  backupHasRoom = true
  rig.advance(10_000)
  await rig.sweep()
  expect(rig.tries()).toBe(2)
  expect(rig.continued).toEqual(['s1'])

  const stillFull = createPauseSweepRig('codex', async (request) => {
    stillFull.applySettings({
      accountCooldowns: { codex: { 'v1:host:a:w': stillFull.now() + 3_600_000 } }
    })
    return { reasons: [{ cut: request.cuts[0], reason: 'all-cooling-down' }] }
  })
  await runSweeps(stillFull, 30)
  expect(stillFull.tries()).toBe(2)
})

it('treats a timed-out wait on an in-flight switch as waiting rather than a 60s timeout pause', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const t0 = 1_800_000_000_000
  vi.setSystemTime(t0)
  const root = mkdtempSync(join(tmpdir(), 'orca-switch-waiter-'))
  installFakeAppEnvironment({ getPath: () => root })
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  let peerEntered!: () => void
  const entered = new Promise<void>((resolve) => {
    peerEntered = resolve
  })
  let releasePeer!: () => void
  const rig = createPauseSweepRig('codex', (request) => hostAdapter.switch(request), {
    root,
    now: t0
  })
  const hostAdapter = createCodexHostSwitchAdapter(rig, root, {
    accountMutationIdle: () => true,
    markAccountSignedOut: async () => {},
    selectHostAccountIfIdle: async (id: string, beforeCommit: (ok: () => boolean) => void) => {
      beforeCommit(() => true)
      return { accounts: [], ...selectCodex(rig, id) }
    }
  })

  const peer = hostAdapter.switch({
    provider: 'codex',
    hostId: 'local',
    cuts: [
      {
        id: 'peer',
        cut: { ...rig.cut, turnItemId: 'peer-turn' },
        home: rig.home,
        sourceProof: { kind: 'managed', accountId: 'a' }
      }
    ],
    isCurrent: () => true,
    // Hold inFlightSwitch past 15s (e.g. session serialization) while the mutation queue stays idle.
    commitAtCut: async () => {
      peerEntered()
      await new Promise<void>((resolve) => {
        releasePeer = resolve
      })
      return undefined
    }
  })
  await entered
  const waiterSweep = rig.sweep()
  rig.advance(15_000)
  await vi.advanceTimersByTimeAsync(15_000)
  await waiterSweep
  expect(rig.tries()).toBe(1)
  expect(
    tracked.filter(
      (e) => e.event === 'automatic_account_switch_attempt' && e.props.reason === 'timeout'
    )
  ).toEqual([])

  releasePeer()
  await peer
  rig.advance(10_000)
  vi.setSystemTime(rig.now())
  await rig.sweep()
  expect(rig.tries()).toBe(2)
  expect(rig.settings().activeCodexManagedAccountId).toBe('b')
  expect(rig.continued).toEqual(['s1'])
})

it('pauses slow selections while the mutation queue is busy, ends the pause when selection commits, and keeps the idle guard for ordinary results', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const t0 = 1_800_000_000_000
  vi.setSystemTime(t0)
  const root = mkdtempSync(join(tmpdir(), 'orca-switch-slow-'))
  installFakeAppEnvironment({ getPath: () => root })
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))

  const makeSlowRig = () => {
    let finishSelect: ((moved: boolean) => void) | undefined
    let onSelectEntered: (() => void) | undefined
    let queue!: HostAccountMutationQueue
    const rig = createPauseSweepRig(
      'codex',
      (request) =>
        switchAccountAfterLimit(
          { ...request, provider: 'codex' },
          codexSwitchDeps(
            rig,
            (id, beforeCommit) =>
              queue.automaticSwitchIfIdle(async (stillIdle) => {
                beforeCommit(stillIdle)
                const ok = await new Promise<boolean>((resolve) => {
                  finishSelect = resolve
                  onSelectEntered?.()
                })
                return ok ? selectCodex(rig, id) : undefined
              }),
            queue.idle
          )
        ),
      { root, now: t0, idle: () => queue.idle() }
    )
    queue = new HostAccountMutationQueue('codex', {
      getSettings: rig.settings,
      updateSettings: rig.applySettings
    })
    return {
      rig,
      queue,
      waitSelectEntered: () => new Promise<void>((resolve) => void (onSelectEntered = resolve)),
      resolveSelect: (ok: boolean) => finishSelect?.(ok)
    }
  }

  // 1. Failing slow selections stay paused for 60s (4 tries in 5 min instead of 12).
  const slowFail = makeSlowRig()
  while (slowFail.rig.now() - t0 < 300_000) {
    const entered = slowFail.waitSelectEntered()
    let settled = false
    const p = slowFail.rig.sweep().then(() => void (settled = true))
    await Promise.race([entered, p])
    if (!settled) {
      expect(slowFail.queue.idle()).toBe(false)
      slowFail.rig.advance(15_000)
      await vi.advanceTimersByTimeAsync(15_000)
      await p
      expect(slowFail.queue.idle()).toBe(false)
      slowFail.resolveSelect(false)
      await vi.waitFor(() => expect(slowFail.queue.idle()).toBe(true))
    }
    slowFail.rig.advance(10_000)
  }
  expect(slowFail.rig.tries()).toBe(4)

  // 2. If a timed-out selection commits later, the changed selection ends the 60s pause at the next sweep.
  const slowCommit = makeSlowRig()
  const entered = slowCommit.waitSelectEntered()
  const first = slowCommit.rig.sweep()
  await entered
  slowCommit.rig.advance(15_000)
  await vi.advanceTimersByTimeAsync(15_000)
  await first
  expect(slowCommit.rig.tries()).toBe(1)
  expect(slowCommit.queue.idle()).toBe(false)
  slowCommit.rig.advance(5_000)
  slowCommit.resolveSelect(true)
  await vi.waitFor(() => expect(slowCommit.queue.idle()).toBe(true))
  expect(slowCommit.rig.settings().activeCodexManagedAccountId).toBe('b')
  slowCommit.rig.advance(5_000)
  await slowCommit.rig.sweep()
  expect(slowCommit.rig.tries()).toBe(2)
  expect(slowCommit.rig.continued).toEqual(['s1'])

  // 3. Ordinary no-room results keep the idle guard (no 300s pause saved while busy).
  let busy = false
  const ordinaryBusy = createPauseSweepRig(
    'codex',
    async (request) => {
      busy = true
      return { reasons: [{ cut: request.cuts[0], reason: 'all-cooling-down' }] }
    },
    { idle: () => !busy }
  )
  ordinaryBusy.applySettings({
    accountCooldowns: { codex: { 'v1:host:a:w': ordinaryBusy.now() + 3_600_000 } }
  })
  await ordinaryBusy.sweep()
  expect(ordinaryBusy.tries()).toBe(1)
  busy = false
  ordinaryBusy.advance(10_000)
  await ordinaryBusy.sweep()
  expect(ordinaryBusy.tries()).toBe(2)
})

it('holds the 60s failure pause while still retrying at an earlier candidate reset, not after it passes', async () => {
  const t0 = 1_800_000_000_000
  const resetAt = t0 + 20_000
  let fail = true
  const rateLimits = createCodexBackupResetRateLimits(t0, resetAt)
  const rig = createPauseSweepRig(
    'codex',
    async (request) => {
      rig.applySettings({
        accountCooldowns: { codex: { 'v1:m:a:all': rig.now() + 3_600_000 } }
      })
      if (fail) {
        throw new Error('select failed')
      }
      selectCodex(rig, 'b')
      return { ...request.cuts[0], handled: request.cuts, movedTo: 'b' }
    },
    {
      now: t0,
      earliestSwitchResetAt: (record, now, at) => switchDeps.earliestSwitchResetAt(record, now, at)
    }
  )
  const switchDeps = usageLimitAutoContinueSwitchDeps(rig.settings, () => rateLimits)

  await rig.sweep()
  expect(rig.tries()).toBe(1)

  rig.advance(10_000)
  await rig.sweep()
  expect(rig.tries()).toBe(1)

  // Retry lands at the 20s reset; if it still fails once that reset has passed, the full 60s pause holds.
  rig.advance(10_000)
  await rig.sweep()
  expect(rig.tries()).toBe(2)

  for (let i = 0; i < 5; i += 1) {
    rig.advance(10_000)
    await rig.sweep()
  }
  expect(rig.tries()).toBe(2)

  fail = false
  rig.advance(10_000)
  await rig.sweep()
  expect(rig.tries()).toBe(3)
  expect(rig.settings().activeCodexManagedAccountId).toBe('b')
  expect(rig.continued).toEqual(['s1'])
})

it.each([
  ['no-room', 300_000],
  ['failed', 60_000]
] as const)(
  'retries at the next check when a candidate reset passes during a %s try, then holds the full wait without looping',
  async (kind, waitMs) => {
    const t0 = 1_800_000_000_000
    const resetAt = t0 + 5_000
    const rateLimits = createCodexBackupResetRateLimits(t0, resetAt)
    let attempt = 0
    const rig = createPauseSweepRig(
      'codex',
      async (request) => {
        attempt += 1
        // First try spans the 5s reset (8s long); later tries take 2s so afterNow stays distinct from now.
        rig.advance(attempt === 1 ? 8_000 : 2_000)
        if (kind === 'failed') {
          rig.applySettings({
            accountCooldowns: { codex: { 'v1:m:a:all': rig.now() + 3_600_000 } }
          })
          throw new Error('select failed')
        }
        return { reasons: [{ cut: request.cuts[0], reason: 'all-cooling-down' }] }
      },
      {
        now: t0,
        earliestSwitchResetAt: (record, now, at) =>
          switchDeps.earliestSwitchResetAt(record, now, at)
      }
    )
    if (kind === 'no-room') {
      rig.applySettings({
        accountCooldowns: { codex: { 'v1:m:a:all': t0 + 3_600_000 } }
      })
    }
    const switchDeps = usageLimitAutoContinueSwitchDeps(rig.settings, () => rateLimits)

    await rig.sweep()
    expect(rig.tries()).toBe(1)

    // Next 10s check runs at t0 + 10s (2s after afterNow = t0 + 8s) and retries once for the passed reset.
    rig.advance(2_000)
    await rig.sweep()
    expect(rig.tries()).toBe(2)

    // After the retry ends at t0 + 12s with the reset already past, the full waitMs holds from afterNow (never loops).
    const pauseSweeps = waitMs / 10_000
    for (let i = 0; i < pauseSweeps; i += 1) {
      rig.advance(i === 0 ? 8_000 : 10_000)
      await rig.sweep()
    }
    expect(rig.tries()).toBe(2)

    // Once afterNow + waitMs (t0 + 12s + waitMs) passes, the next 10s check runs.
    rig.advance(10_000)
    await rig.sweep()
    expect(rig.tries()).toBe(3)
  }
)

function createDeferredLeaseSwitchRig(
  runSwitch: (
    request: Parameters<AutomaticSwitchAdapter['switch']>[0],
    state: { calls: number; moved: string[]; deferLease: () => void }
  ) => ReturnType<AutomaticSwitchAdapter['switch']>
) {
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
  const deferLease = () => {
    lease = {
      claimStatus: 'released',
      handoffStage: null,
      unreconciled: false,
      runtimeFence: 2,
      deathEvidence: { ownerFence: 1 }
    }
    attributionOk = false
  }
  const adapter: AutomaticSwitchAdapter = {
    provider: 'codex',
    label: 'Codex',
    after: () => 0,
    idle: () => true,
    stateKey: () => 'A',
    hasOtherAccount: () => true,
    switch: (request) => {
      calls += 1
      return runSwitch(request, { calls, moved, deferLease })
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
      logger: { warn: () => {}, error: () => {} },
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
  return {
    calls: () => calls,
    moved,
    advance: (ms: number) => void (now += ms),
    restore: (resetLease = false) => {
      if (resetLease) {
        lease = { runtimeFence: 1 }
      }
      attributionOk = true
    },
    runSweep: async () => {
      const sweep = controller.begin(
        () => false,
        () => attributionOk
      )!
      sweep.collect('s1', cut)
      await sweep.apply()
    }
  }
}

it('does not remember a deferred lease-release check as an unchanged 5-minute skip', async () => {
  const rig = createDeferredLeaseSwitchRig(async ({ cuts, isCurrent, commitAtCut }, state) => {
    if (state.calls === 1) {
      // Dead-agent lease release lands mid-switch: check() returns 'defer', not a permanent 'no'.
      state.deferLease()
    }
    const handled = cuts.filter(isCurrent)
    if (!handled.length) {
      return undefined
    }
    return commitAtCut(handled[0], async () => {
      state.moved.push(handled[0].id)
      return { ...handled[0], handled, movedTo: 'B' }
    })
  })

  await rig.runSweep()
  expect(rig.calls()).toBe(1)
  expect(rig.moved).toEqual([])

  // 10s later (well under UNCHANGED_SKIP_MS = 5 min), same stamp must retry immediately.
  rig.advance(10_000)
  rig.restore()
  await rig.runSweep()
  expect(rig.calls()).toBe(2)
  expect(rig.moved).toEqual(['s1'])
})

it('pauses 60s when a deferred check is followed by a throw, and retries immediately when defer causes person_or_newer_work', async () => {
  const thrown = createDeferredLeaseSwitchRig(async ({ cuts, isCurrent }, state) => {
    if (state.calls === 1) {
      state.deferLease()
    }
    isCurrent(cuts[0])
    throw new Error('select failed')
  })
  await thrown.runSweep()
  expect(thrown.calls()).toBe(1)
  thrown.restore(true)
  for (let i = 1; i < 30; i += 1) {
    thrown.advance(10_000)
    await thrown.runSweep()
  }
  expect(thrown.calls()).toBe(5)

  const commitDefer = createDeferredLeaseSwitchRig(async ({ cuts, commitAtCut }, state) => {
    if (state.calls === 1) {
      state.deferLease()
    }
    // commitAtCut turns !isCurrent into stop('person_or_newer_work') when check() returns 'defer'.
    return commitAtCut(cuts[0], async () => {
      state.moved.push(cuts[0].id)
      return { ...cuts[0], handled: cuts, movedTo: 'B' }
    })
  })
  await commitDefer.runSweep()
  expect(commitDefer.calls()).toBe(1)
  expect(commitDefer.moved).toEqual([])
  commitDefer.advance(10_000)
  commitDefer.restore(true)
  await commitDefer.runSweep()
  expect(commitDefer.calls()).toBe(2)
  expect(commitDefer.moved).toEqual(['s1'])
})
