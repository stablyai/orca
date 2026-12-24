import { afterEach, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../../providers/accounts/automatic-switch-adapter'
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
              switch: async (request): Promise<AutomaticAccountSwitchResult | undefined> => {
                calls += 1
                const trigger = request.cuts[0]!
                if (waits-- > 0) {
                  return { reasons: [], deferred: [trigger] }
                }
                return request.commitAtCut(trigger, async () => {
                  committed += 1
                  return trigger
                })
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
  wslDistro?: string
  switchFn: AutomaticSwitchAdapter['switch']
  switchingOn?: () => boolean
  autoContinue?: () => boolean
  accountKey?: () => string
  launchAccountId?: (id: string) => string | undefined
  now?: () => number
  targetHold?: AutomaticSwitchAdapter['targetHold']
}) {
  const home = { variable: 'CODEX_HOME' as const, path: '/tmp/orca-tel-codex' }
  let currentHome = home
  let moves = 0
  const rig = await createQueuedMessageTestRig({
    restartable: true,
    attach: { accountHome: home },
    ...(opts.wslDistro ? { location: { ...HOST_TEST_LOCATION, wslDistro: opts.wslDistro } } : {}),
    acquiredAccountHome: () => currentHome,
    accountKey: opts.accountKey ?? (() => currentHome.path),
    now: opts.now ?? (() => NOW),
    usageLimitAutoContinue: {
      accountWitness: () => currentHome.path,
      isAccountSwitchingEnabled: opts.switchingOn ?? (() => true),
      isAutomaticAccountSwitchingOn: opts.switchingOn ?? (() => true),
      isEnabled: opts.autoContinue ?? (() => true),
      isWorkspaceAsleep: () => false,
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
            after: () => 0,
            idle: () => true,
            stateKey: () => 'same',
            hasOtherAccount: () => true,
            ...(opts.targetHold ? { targetHold: opts.targetHold } : {}),
            switch: async (req) => {
              const out = await opts.switchFn(req)
              if (out && !('reasons' in out)) {
                moves += 1
                currentHome = { ...home, path: `${home.path}-m${moves}` }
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

it('sends 1 attempt across 300 passes, previous=timeout on move, nothing after reset, and emits limit_reached on off->on', async () => {
  const tracked = spyTrack()
  let now = NOW
  let mode: 'timeout' | 'move' = 'timeout'
  let switchCalls = 0
  const rig = await createCodexSwitchRig({
    now: () => now,
    switchFn: async ({ cuts, stop }) => {
      switchCalls += 1
      return mode === 'timeout' ? stop?.('timeout') : { ...cuts[0]!, movedTo: 'B' }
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

it('records per-chat reasons in a batch and ignores deferred cuts', async () => {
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

it('records one ineligible decision when the chat cannot enter a batch', async () => {
  const tracked = spyTrack()
  const rig = await createCodexSwitchRig({
    wslDistro: 'Ubuntu',
    switchFn: async () => {
      throw new Error('unexpected switch')
    }
  })
  try {
    const { journal } = await rig.host.conversation(SESSION)
    await appendUsageLimitedTurn(journal, {
      resetsAt: NOW + 600_000,
      fence: rig.store.getRecord(SESSION)!.lease.runtimeFence,
      at: NOW
    })
    await rig.host.usageLimitContinue.tick()
    await rig.host.usageLimitContinue.tick()
    expect(
      tracked
        .filter((c) => c.event === 'automatic_account_switch_attempt')
        .map((c) => c.props.reason)
    ).toEqual(['not_eligible'])
  } finally {
    await rig.dispose()
  }
})
