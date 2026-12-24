import { afterEach, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AutomaticAccountSwitchReason } from '../../../../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import type {
  AutomaticAccountSwitchOutcome,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../../providers/accounts/automatic-switch-adapter'
import { withSkipTelemetryReason } from '../../../../telemetry/automatic-account-switch-limit-telemetry'
import { ACP_LAUNCH_SPECS } from '../../../../acp/launch/acp-launch-registry'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import * as telemetryClient from '../../../../telemetry/client'
import { validate } from '../../../../telemetry/validator'
import { structuredAgentsDeclaringNothing } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { readTestJournalSnapshot } from '../../../agent-session-journal/journal-observation.test-support'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

afterEach(() => {
  vi.restoreAllMocks()
})

it('asks again on the next sweep after a busy wait, with no backoff or note, then switches', async () => {
  const openCodeSpec = ACP_LAUNCH_SPECS.find((spec) => spec.agent === 'opencode')!
  const profileId = '11111111-1111-4111-8111-111111111111'
  const home = {
    kind: 'opencode' as const,
    locator: { kind: 'managed' as const, managedProfileId: profileId }
  }
  let now = NOW + 1
  let waits = 2
  let committed = 0
  let calls = 0
  let rig: Awaited<ReturnType<typeof createQueuedMessageTestRig>> | undefined
  try {
    rig = await createQueuedMessageTestRig({
      hostDeps: {
        agents: structuredAgentsDeclaringNothing([acpStructuredAgentDefinition(openCodeSpec)])
      },
      attach: {
        provider: 'opencode',
        agent: 'opencode',
        providerHandle: undefined,
        accountHome: home
      },
      acquiredAccountHome: () => home,
      accountKey: () => profileId,
      now: () => now,
      usageLimitAutoContinue: {
        isAccountSwitchingEnabled: () => true,
        isEnabled: () => false,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        automaticSwitchAdapters: new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
          [
            'opencode',
            {
              provider: 'opencode',
              label: 'OpenCode',
              after: () => 0,
              idle: () => true,
              // Unchanged state would back off an attempt that decided something.
              stateKey: () => 'unchanged',
              switch: async (request): Promise<AutomaticAccountSwitchOutcome> => {
                calls += 1
                const trigger = request.cuts[0]!
                if (waits-- > 0) {
                  return { reasons: [], deferred: [trigger] }
                }
                return (
                  (await request.commitAtCut(trigger, async () => {
                    committed += 1
                    return trigger
                  })) ?? { stopped: 'person_or_newer_work' }
                )
              }
            }
          ]
        ])
      }
    })
    const { host, store } = rig
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    await host.setSessionTabVisibility(SESSION, true)
    const { journal } = await host.conversation(SESSION)
    await appendUsageLimitedTurn(journal, {
      resetsAt: NOW + 60 * 60_000,
      fence: store.getRecord(SESSION)!.lease.runtimeFence
    })
    const notes = async () =>
      (await readTestJournalSnapshot(journal)).items.filter((item) => item.body.kind === 'status')
    const limitNotice = await notes()

    await host.usageLimitContinue.tick()
    now += 10_000
    await host.usageLimitContinue.tick()
    expect({ calls, committed, notes: await notes() }).toEqual({
      calls: 2,
      committed: 0,
      notes: limitNotice
    })

    now += 10_000
    await host.usageLimitContinue.tick()
    expect({ calls, committed }).toEqual({ calls: 3, committed: 1 })
    expect((await notes()).map((item) => item.body)).toContainEqual(
      expect.objectContaining({
        text: 'Switched this host to the next OpenCode account automatically.'
      })
    )
  } finally {
    await rig?.dispose()
  }
})

type TrackedCall = { event: string; props: Record<string, unknown> }

function spyTrack(): TrackedCall[] {
  const calls: TrackedCall[] = []
  vi.spyOn(telemetryClient, 'track').mockImplementation((event, props) => {
    const payload: Record<string, unknown> = props && typeof props === 'object' ? { ...props } : {}
    expect(validate(event, payload).ok).toBe(true)
    calls.push({ event, props: payload })
    return true
  })
  return calls
}

async function createCodexSwitchRig(opts: {
  switchFn: AutomaticSwitchAdapter['switch']
  switchingOn?: () => boolean
  autoContinue?: () => boolean
  asleep?: () => boolean
  accountKey?: () => string
  launchAccountId?: (id: string) => string | undefined
  stateKey?: () => string
  wslDistro?: string | null
  now?: () => number
  after?: () => number
  targetHold?: AutomaticSwitchAdapter['targetHold']
  beforeMove?: () => void
}) {
  const home = { variable: 'CODEX_HOME' as const, path: '/tmp/orca-tel-codex' }
  let currentHome = home
  let moves = 0
  const rig = await createQueuedMessageTestRig({
    restartable: true,
    attach: { accountHome: home },
    ...(opts.wslDistro !== undefined
      ? { location: { ...HOST_TEST_LOCATION, wslDistro: opts.wslDistro } }
      : {}),
    acquiredAccountHome: () => currentHome,
    accountKey: opts.accountKey ?? (() => currentHome.path),
    now: opts.now ?? (() => NOW),
    usageLimitAutoContinue: {
      accountWitness: () => currentHome.path,
      isAccountSwitchingEnabled: opts.switchingOn ?? (() => true),
      isAutomaticAccountSwitchingOn: opts.switchingOn ?? (() => true),
      isEnabled: opts.autoContinue ?? (() => true),
      isWorkspaceAsleep: opts.asleep ?? (() => false),
      ...(opts.launchAccountId
        ? { launchAccountId: (record) => opts.launchAccountId!(record.sessionId) }
        : {}),
      subscribe: () => () => {},
      automaticSwitchAdapters: new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
        [
          'codex',
          {
            provider: 'codex',
            label: 'Codex',
            after: opts.after ?? (() => 0),
            idle: () => true,
            stateKey: opts.stateKey ?? (() => 'same'),
            hasOtherAccount: () => true,
            ...(opts.targetHold ? { targetHold: opts.targetHold } : {}),
            switch: async (req) => {
              const out = await opts.switchFn(req)
              if (out && !('reasons' in out) && !('stopped' in out)) {
                moves += 1
                currentHome = { ...home, path: `${home.path}-m${moves}` }
                opts.beforeMove?.()
              }
              return out
            }
          }
        ]
      ])
    }
  })
  rig.host.deps.launchAccountHome = async () => currentHome
  await eventually(() =>
    expect(rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await rig.host.setSessionTabVisibility(SESSION, true)
  return rig
}

it('preserves notes, 300s/60s backoff, and verdicts for every stopped exit and expired busy wait', async () => {
  const stoppedReasons: AutomaticAccountSwitchReason[] = [
    'timeout',
    'could-not-check',
    'switch_failed',
    'external_login',
    'source_unknown',
    'not_eligible',
    'person_or_newer_work'
  ]
  for (const reason of stoppedReasons) {
    const tracked = spyTrack()
    let now = NOW
    let calls = 0
    const rig = await createCodexSwitchRig({
      now: () => now,
      switchFn: async () => {
        calls += 1
        return { stopped: reason }
      }
    })
    try {
      const { journal } = await rig.host.conversation(SESSION)
      const fence = rig.store.getRecord(SESSION)!.lease.runtimeFence
      await appendUsageLimitedTurn(journal, { resetsAt: NOW + 7_200_000, fence, at: now })
      const beforeNotes = (await readTestJournalSnapshot(journal)).items.filter(
        (i) => i.body.kind === 'status'
      )
      const turn = agentJournalItemKey({ provider: 'orca', clientMessageId: 'usage-limited' })
      await rig.host.usageLimitContinue.tick()
      expect(await rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, turn)).toBe('stays')
      expect(
        (await readTestJournalSnapshot(journal)).items.filter((i) => i.body.kind === 'status')
      ).toEqual(beforeNotes)
      // Unchanged stopped result uses 300s backoff (not 60s error backoff).
      now += 61_000
      await rig.host.usageLimitContinue.tick()
      expect(calls).toBe(1)
      now += 240_000
      await rig.host.usageLimitContinue.tick()
      expect(calls).toBe(2)
      const attempts = tracked.filter((c) => c.event === 'automatic_account_switch_attempt')
      expect(attempts).toHaveLength(1)
      expect(attempts[0]!.props.reason).toBe(reason)
    } finally {
      await rig.dispose()
    }
    vi.restoreAllMocks()
  }

  // Throw keeps 60s error backoff, no note, stays verdict, and records switch_failed/threw.
  const trackedThrow = spyTrack()
  let now = NOW
  let throwCalls = 0
  const throwRig = await createCodexSwitchRig({
    now: () => now,
    switchFn: async () => {
      throwCalls += 1
      throw new Error('boom')
    }
  })
  try {
    const { journal } = await throwRig.host.conversation(SESSION)
    await appendUsageLimitedTurn(journal, {
      resetsAt: NOW + 7_200_000,
      fence: throwRig.store.getRecord(SESSION)!.lease.runtimeFence,
      at: now
    })
    const turn = agentJournalItemKey({ provider: 'orca', clientMessageId: 'usage-limited' })
    await throwRig.host.usageLimitContinue.tick()
    expect(await throwRig.host.usageLimitContinue.awaitLimitSwitch(SESSION, turn)).toBe('stays')
    now += 50_000
    await throwRig.host.usageLimitContinue.tick()
    expect(throwCalls).toBe(1)
    now += 15_000
    await eventually(async () => {
      await throwRig.host.usageLimitContinue.tick()
      expect(throwCalls).toBe(2)
    })
    expect(
      trackedThrow.filter((c) => c.event === 'automatic_account_switch_attempt').map((c) => c.props)
    ).toEqual([
      expect.objectContaining({
        outcome: 'failed',
        failure_class: 'threw',
        reason: 'switch_failed'
      })
    ])
  } finally {
    await throwRig.dispose()
  }
  vi.restoreAllMocks()

  // Expired busy wait writes identical could-not-check note while telemetry records timeout.
  const trackedBusy = spyTrack()
  const busyRig = await createCodexSwitchRig({
    switchFn: async ({ cuts }) => ({
      reasons: [withSkipTelemetryReason({ cut: cuts[0]!, reason: 'could-not-check' }, 'timeout')]
    })
  })
  try {
    const { journal } = await busyRig.host.conversation(SESSION)
    await appendUsageLimitedTurn(journal, {
      resetsAt: NOW + 7_200_000,
      fence: busyRig.store.getRecord(SESSION)!.lease.runtimeFence,
      at: NOW
    })
    await busyRig.host.usageLimitContinue.tick()
    const texts = (await readTestJournalSnapshot(journal)).items
      .filter((i) => i.body.kind === 'status')
      .map((i) => (i.body.kind === 'status' ? i.body.text : ''))
    expect(texts).toContain(
      "Couldn't check the other Codex accounts, so this chat stays on this one."
    )
    expect(
      trackedBusy.filter((c) => c.event === 'automatic_account_switch_attempt').map((c) => c.props)
    ).toEqual([expect.objectContaining({ outcome: 'failed', reason: 'timeout' })])
  } finally {
    await busyRig.dispose()
  }
})

it('sends 1 attempt across 300 passes, previous=timeout on move, nothing after reset, and emits limit_reached on off->on', async () => {
  const tracked = spyTrack()
  let now = NOW
  let mode: 'timeout' | 'move' = 'timeout'
  let switchCalls = 0
  const rig = await createCodexSwitchRig({
    now: () => now,
    switchFn: async ({ cuts }) => {
      switchCalls += 1
      return mode === 'timeout' ? { stopped: 'timeout' } : { ...cuts[0]!, movedTo: 'B' }
    }
  })
  try {
    const { journal } = await rig.host.conversation(SESSION)
    await appendUsageLimitedTurn(journal, {
      resetsAt: NOW + 48 * 3_600_000,
      fence: rig.store.getRecord(SESSION)!.lease.runtimeFence,
      at: now
    })
    for (let i = 0; i < 300; i++) {
      const target = i + 1
      await eventually(async () => {
        await rig.host.usageLimitContinue.tick()
        expect(switchCalls).toBe(target)
      })
      now += 301_000
    }
    expect(switchCalls).toBe(300)
    expect(
      tracked.filter((c) => c.event === 'automatic_account_switch_limit_reached')
    ).toHaveLength(1)
    expect(tracked.filter((c) => c.event === 'automatic_account_switch_attempt')).toHaveLength(1)
    mode = 'move'
    await eventually(async () => {
      await rig.host.usageLimitContinue.tick()
      expect(
        tracked.filter((c) => c.event === 'automatic_account_switch_attempt').map((c) => c.props)
      ).toEqual([
        expect.objectContaining({ outcome: 'failed', reason: 'timeout' }),
        expect.objectContaining({ outcome: 'moved', previous: 'timeout' })
      ])
    })
  } finally {
    await rig.dispose()
  }
  vi.restoreAllMocks()

  // Passed reset sends nothing; off->on stays silent while off then sends limit_reached(true) + attempt.
  const trackedOff = spyTrack()
  let now2 = NOW
  let switchingOn = false
  const rig2 = await createCodexSwitchRig({
    now: () => now2,
    switchingOn: () => switchingOn,
    autoContinue: () => false,
    switchFn: async ({ cuts }) => ({ reasons: [{ cut: cuts[0]!, reason: 'no-other-account' }] })
  })
  try {
    const { journal } = await rig2.host.conversation(SESSION)
    await appendUsageLimitedTurn(journal, {
      resetsAt: NOW + 600_000,
      fence: rig2.store.getRecord(SESSION)!.lease.runtimeFence,
      at: now2
    })
    const switchEvents = () =>
      trackedOff.filter((c) => c.event.startsWith('automatic_account_switch_'))
    await rig2.host.usageLimitContinue.tick()
    expect(switchEvents()).toEqual([])
    switchingOn = true
    await rig2.host.usageLimitContinue.tick()
    expect(
      switchEvents().map((c) => [c.event, c.props.reason ?? c.props.automatic_switching_enabled])
    ).toEqual([
      ['automatic_account_switch_limit_reached', true],
      ['automatic_account_switch_attempt', 'no-other-account']
    ])
    // Advance past reset: sends nothing more (keeps last reason).
    now2 = NOW + 601_000
    await rig2.host.usageLimitContinue.tick()
    expect(switchEvents()).toHaveLength(2)
  } finally {
    await rig2.dispose()
  }
})

it.each(['continue', 'close'] as const)(
  'keeps waiting chat pending without false not_continued, then settles on %s',
  async (action) => {
    const tracked = spyTrack()
    let now = NOW
    let holdUntil = NOW + 5_000
    const rig = await createCodexSwitchRig({
      now: () => now,
      targetHold: () => (holdUntil > now ? holdUntil : undefined),
      switchFn: async ({ cuts }) => ({ ...cuts[0]!, movedTo: 'B' })
    })
    try {
      const { journal } = await rig.host.conversation(SESSION)
      await appendUsageLimitedTurn(journal, {
        resetsAt: NOW + 3_600_000,
        fence: rig.store.getRecord(SESSION)!.lease.runtimeFence,
        at: NOW
      })
      const turn = agentJournalItemKey({ provider: 'orca', clientMessageId: 'usage-limited' })
      await rig.host.usageLimitContinue.tick()
      // Waiting hold releases worker verdict as stays immediately (same as main) while keeping continued pending.
      expect(await rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, turn)).toBe('stays')
      expect(tracked.filter((c) => c.event === 'automatic_account_switch_continued')).toEqual([])
      if (action === 'continue') {
        now = holdUntil + 16_000
        holdUntil = 0
        await eventually(async () => {
          await rig.host.usageLimitContinue.tick()
          if (rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
            rig.proveOpen()
          }
          expect(
            tracked
              .filter((c) => c.event === 'automatic_account_switch_continued')
              .map((c) => c.props)
          ).toEqual([expect.objectContaining({ result: 'turn_started' })])
        })
      } else {
        await rig.host.setSessionTabVisibility(SESSION, false)
        await eventually(async () => {
          await rig.host.usageLimitContinue.tick()
          expect(
            tracked
              .filter((c) => c.event === 'automatic_account_switch_continued')
              .map((c) => c.props)
          ).toEqual([
            expect.objectContaining({ result: 'not_continued', reason: 'person_or_newer_work' })
          ])
        })
      }
    } finally {
      await rig.dispose()
    }
  }
)

it('reports external_login for direct login, API key, and gcloud, not_eligible for WSL/chain>=1, and per-chat reasons in one batch', async () => {
  for (const authId of ['auth:oauth-personal', 'auth:gemini-api-key', 'auth:agent-platform']) {
    const tracked = spyTrack()
    const rig = await createCodexSwitchRig({
      accountKey: () => authId,
      launchAccountId: () => authId,
      switchFn: async () => ({ stopped: 'external_login' })
    })
    try {
      const { journal } = await rig.host.conversation(SESSION)
      await appendUsageLimitedTurn(journal, {
        resetsAt: NOW + 3_600_000,
        fence: rig.store.getRecord(SESSION)!.lease.runtimeFence,
        at: NOW
      })
      await rig.host.usageLimitContinue.tick()
      expect(
        tracked.filter((c) => c.event === 'automatic_account_switch_attempt').map((c) => c.props)
      ).toEqual([
        expect.objectContaining({
          outcome: 'skipped',
          skip_reason: 'external_login',
          reason: 'external_login'
        })
      ])
    } finally {
      await rig.dispose()
    }
    vi.restoreAllMocks()
  }

  // Enabled WSL chat never reaches switch() and emits not_eligible once.
  const trackedWsl = spyTrack()
  const wslSwitch = vi.fn(async (): Promise<AutomaticAccountSwitchOutcome> => ({
    stopped: 'person_or_newer_work'
  }))
  const wslRig = await createCodexSwitchRig({ wslDistro: 'Ubuntu', switchFn: wslSwitch })
  try {
    const { journal } = await wslRig.host.conversation(SESSION)
    await appendUsageLimitedTurn(journal, {
      resetsAt: NOW + 3_600_000,
      fence: wslRig.store.getRecord(SESSION)!.lease.runtimeFence,
      at: NOW
    })
    await wslRig.host.usageLimitContinue.tick()
    await wslRig.host.usageLimitContinue.tick()
    expect(wslSwitch).not.toHaveBeenCalled()
    expect(
      trackedWsl.filter((c) => c.event === 'automatic_account_switch_attempt').map((c) => c.props)
    ).toEqual([
      expect.objectContaining({
        outcome: 'skipped',
        skip_reason: 'not_eligible',
        reason: 'not_eligible'
      })
    ])
  } finally {
    await wslRig.dispose()
  }
  vi.restoreAllMocks()

  // Multi-chat batch: each chat gets its own reason, never a sibling's; deferred stays silent.
  const trackedBatch = spyTrack()
  let attachKey = 'acct-a'
  const batchRig = await createCodexSwitchRig({
    autoContinue: () => false,
    accountKey: () => attachKey,
    launchAccountId: (id) => (id === 'chat-ext' ? 'auth:oauth-personal' : 'acct-a'),
    switchFn: async ({ cuts }) => ({
      reasons: [
        { cut: cuts.find((c) => c.id === 'chat-cool')!, reason: 'all-cooling-down' },
        { cut: cuts.find((c) => c.id === SESSION)!, reason: 'all-paused' }
      ],
      deferred: [cuts.find((c) => c.id === 'chat-defer')!]
    })
  })
  try {
    const home = batchRig.store.getRecord(SESSION)!.accountHome
    for (const id of ['chat-cool', 'chat-defer', 'chat-ext']) {
      attachKey = id === 'chat-ext' ? 'auth:oauth-personal' : 'acct-a'
      const env = {
        ...hostTestAttachParams(null).envelope,
        sessionId: id,
        clientOperationId: hostTestOperationId()
      }
      expect(
        await batchRig.host.attach(
          QUEUED_RIG_CALLER,
          hostTestAttachParams(null, { envelope: env, accountHome: home })
        )
      ).toMatchObject({ ok: true })
      await batchRig.host.setSessionTabVisibility(id, true)
      await eventually(() =>
        expect(batchRig.host.collaboratorsForTests().sessions.get(id)?.child?.phase).toBe('ready')
      )
    }
    attachKey = 'acct-a'
    for (const id of [SESSION, 'chat-cool', 'chat-defer', 'chat-ext']) {
      const { journal } = await batchRig.host.conversation(id)
      await appendUsageLimitedTurn(journal, {
        resetsAt: NOW + 3_600_000,
        fence: batchRig.store.getRecord(id)!.lease.runtimeFence,
        at: NOW
      })
    }
    await batchRig.host.usageLimitContinue.tick()
    // Deferred chat stays silent; other 3 each emit their own distinct reason.
    const reasons = trackedBatch
      .filter((c) => c.event === 'automatic_account_switch_attempt')
      .map((c) => c.props.reason)
      .sort()
    expect(reasons).toEqual(['all-cooling-down', 'all-paused', 'external_login'])
  } finally {
    await batchRig.dispose()
  }
})
