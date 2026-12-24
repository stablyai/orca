import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { EventName } from '../../../../../shared/telemetry/telemetry-event-classification'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchStop
} from '../../../../providers/accounts/automatic-switch-adapter'
import { ACP_LAUNCH_SPECS } from '../../../../acp/launch/acp-launch-registry'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import { AutomaticSwitchContinuationTracker } from '../../../../telemetry/automatic-account-switch-telemetry'
import * as telemetryClient from '../../../../telemetry/client'
import { validate } from '../../../../telemetry/validator'
import { structuredAgentsDeclaringNothing } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { readTestJournalSnapshot } from '../../../agent-session-journal/journal-observation.test-support'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams,
  hostTestOperationId,
  hostTestRestingOptionsRecord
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

const turn = agentJournalItemKey({ provider: 'orca', clientMessageId: 'usage-limited' })
type TrackedCall = { event: EventName; props: Record<string, unknown> }

function spyTrack(): TrackedCall[] {
  const calls: TrackedCall[] = []
  vi.spyOn(telemetryClient, 'track').mockImplementation((event, props) => {
    const payload: Record<string, unknown> = props && typeof props === 'object' ? { ...props } : {}
    calls.push({ event, props: payload })
    return true
  })
  onTestFinished(() => {
    for (const { event, props } of calls) {
      expect(validate(event, props).ok).toBe(true)
    }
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
  const moveHost = () => {
    moves += 1
    currentHome = { ...home, path: `${home.path}-m${moves}` }
  }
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
                moveHost()
              }
              return out
            }
          }
        ]
      ])
    }
  })
  onTestFinished(rig.dispose)
  rig.host.deps.launchAccountHome = async () => currentHome
  await eventually(() =>
    expect(rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await rig.host.setSessionTabVisibility(SESSION, true)
  const limitChat = async (duration = 3_600_000, id = SESSION) => {
    const { journal } = await rig.host.conversation(id)
    await appendUsageLimitedTurn(journal, {
      resetsAt: NOW + duration,
      fence: rig.store.getRecord(id)!.lease.runtimeFence,
      at: NOW
    })
  }
  const restart = async () => {
    rig.crashRestartHostProcess()
    rig.host.deps.launchAccountHome = async () => currentHome
    await rig.host.setSessionTabVisibility(SESSION, true)
  }
  return Object.assign(rig, { moveHost, limitChat, restart })
}

function attempts(calls: TrackedCall[]) {
  return calls.filter((c) => c.event === 'automatic_account_switch_attempt').map((c) => c.props)
}

it('records a held follower moving during unchanged backoff', async () => {
  const tracked = spyTrack()
  let now = NOW
  const rig = await createCodexSwitchRig({
    now: () => now,
    targetHold: () => (now < NOW + 5_000 ? NOW + 5_000 : undefined),
    switchFn: async ({ stop }) => stop?.('source_unknown')
  })
  rig.moveHost()
  await rig.limitChat()
  await rig.host.usageLimitContinue.tick()
  now += 21_000
  await rig.host.usageLimitContinue.tick()
  await eventually(async () => {
    if (rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
      rig.proveOpen()
    }
    await rig.host.usageLimitContinue.tick()
    expect(await rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, turn)).toBe('moved')
  })
  expect(attempts(tracked)).toMatchObject([
    { reason: 'source_unknown' },
    { outcome: 'moved', previous: 'source_unknown' }
  ])
})

it('keeps an internal wait silent until timeout', async () => {
  const tracked = spyTrack()
  let now = NOW
  const rig = await createCodexSwitchRig({
    now: () => now,
    switchFn: async ({ stop }) => stop?.(now === NOW ? 'waiting' : 'timeout')
  })
  await rig.limitChat()
  await rig.host.usageLimitContinue.tick()
  expect(await rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, turn)).toBe('stays')
  expect(attempts(tracked)).toEqual([])
  now += 301_000
  await eventually(async () => {
    await rig.host.usageLimitContinue.tick()
    expect(attempts(tracked)).toMatchObject([{ reason: 'timeout' }])
  })
})

it('preserves failed_other when adding the continuation reason', () => {
  const tracked = spyTrack()
  const tracker = new AutomaticSwitchContinuationTracker(() => NOW)
  const record = hostTestRestingOptionsRecord()
  const cut = { turnItemId: 'turn', turnEndedAt: NOW, resetsAt: NOW + 60000, chain: 0 }
  tracker.noteMoved(
    'cut',
    { id: record.sessionId, record, home: record.accountHome!, cut },
    undefined
  )
  tracker.emit('cut', 'failed_other')
  expect(continued(tracked)).toMatchObject([{ result: 'failed_other', reason: 'continue_failed' }])
})

function continued(calls: TrackedCall[]) {
  return calls.filter((c) => c.event === 'automatic_account_switch_continued').map((c) => c.props)
}

it('sends one timeout across 300 passes and remembers it on move', async () => {
  const tracked = spyTrack()
  let now = NOW
  let switchCalls = 0
  const rig = await createCodexSwitchRig({
    now: () => now,
    switchFn: async ({ cuts, stop }) => {
      switchCalls += 1
      return switchCalls <= 300 ? stop?.('timeout') : { ...cuts[0]!, movedTo: 'B' }
    }
  })
  await rig.limitChat(48 * 3_600_000)
  for (let target = 1; target <= 300; target++) {
    await eventually(async () => {
      await rig.host.usageLimitContinue.tick()
      expect(switchCalls).toBe(target)
    })
    now += 301_000
  }
  const limits = tracked.filter((c) => c.event === 'automatic_account_switch_limit_reached')
  expect(limits).toHaveLength(1)
  expect(attempts(tracked)).toHaveLength(1)
  await eventually(async () => {
    await rig.host.usageLimitContinue.tick()
    expect(attempts(tracked)).toEqual([
      expect.objectContaining({ outcome: 'failed', reason: 'timeout' }),
      expect.objectContaining({ outcome: 'moved', previous: 'timeout' })
    ])
  })
})

it('reports enabled limits from opt-in until reset', async () => {
  const tracked = spyTrack()
  let now = NOW
  let switchingOn = false
  const rig = await createCodexSwitchRig({
    now: () => now,
    switchingOn: () => switchingOn,
    autoContinue: () => false,
    switchFn: async ({ cuts }) => ({ reasons: [{ cut: cuts[0]!, reason: 'no-other-account' }] })
  })
  await rig.limitChat(600_000)
  const switchEvents = () => tracked.filter((c) => c.event.startsWith('automatic_account_switch_'))
  await rig.host.usageLimitContinue.tick()
  expect(switchEvents()).toEqual([])
  switchingOn = true
  await rig.host.usageLimitContinue.tick()
  expect(
    switchEvents().map((c) => [c.event, c.props.reason ?? c.props.automatic_switching_enabled])
  ).toEqual([
    ['automatic_account_switch_limit_reached', true],
    ['automatic_account_switch_attempt', 'no-other-account']
  ])
  // Advance past reset: sends nothing more (keeps last reason).
  now = NOW + 601_000
  await rig.host.usageLimitContinue.tick()
  expect(switchEvents()).toHaveLength(2)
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
    await rig.limitChat()
    await rig.host.usageLimitContinue.tick()
    expect(await rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, turn)).toBe('stays')
    expect(continued(tracked)).toEqual([])
    if (action === 'continue') {
      now = holdUntil + 16_000
      holdUntil = 0
      await eventually(async () => {
        await rig.host.usageLimitContinue.tick()
        if (rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
          rig.proveOpen()
        }
        expect(continued(tracked)).toEqual([expect.objectContaining({ result: 'turn_started' })])
      })
    } else {
      await rig.host.setSessionTabVisibility(SESSION, false)
      await eventually(async () => {
        await rig.host.usageLimitContinue.tick()
        expect(continued(tracked)).toEqual([
          expect.objectContaining({ result: 'not_continued', reason: 'person_or_newer_work' })
        ])
      })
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
    await batchRig.limitChat(3_600_000, id)
  }
  await batchRig.host.usageLimitContinue.tick()
  await batchRig.host.usageLimitContinue.tick()
  const reasons = attempts(trackedBatch).map((c) => c.reason)
  expect(reasons.sort()).toEqual(['all-cooling-down', 'all-paused', 'external_login'])
})

it.each([true, false])(
  'uses the live setting for an ineligible chat first seen with switching %s',
  async (initial) => {
    const tracked = spyTrack()
    let enabled = initial
    const rig = await createCodexSwitchRig({
      wslDistro: 'Ubuntu',
      switchingOn: () => enabled,
      switchFn: async () => {
        throw new Error('unexpected switch')
      }
    })
    await rig.limitChat(600_000)
    await rig.host.readUsageLimitContinue(SESSION)
    const limits = () => tracked.filter((c) => c.event === 'automatic_account_switch_limit_reached')
    expect(limits()).toHaveLength(initial ? 1 : 0)
    expect(attempts(tracked)).toEqual([])
    enabled = !initial
    await rig.host.usageLimitContinue.tick()
    expect(attempts(tracked).map((c) => c.reason)).toEqual(enabled ? ['not_eligible'] : [])
    enabled = true
    await rig.host.usageLimitContinue.tick()
    await rig.host.usageLimitContinue.tick()
    expect(limits()).toMatchObject([{ props: { automatic_switching_enabled: true } }])
    expect(attempts(tracked).map((c) => c.reason)).toEqual(['not_eligible'])
  }
)

async function switchNotes(rig: Awaited<ReturnType<typeof createCodexSwitchRig>>) {
  const { journal } = await rig.host.conversation(SESSION)
  return (await readTestJournalSnapshot(journal)).items.flatMap((item) =>
    item.body.kind === 'status' && item.itemId.includes('automatic-switch') ? [item.body.text] : []
  )
}
const LOGIN = "This login can't switch accounts."
const FAILED = "Couldn't switch accounts."

it.each<[AutomaticSwitchStop | 'throws', string, string[]]>([
  ['external_login', 'acct-a', [LOGIN]],
  ['source_unknown', 'auth:gemini-api-key', [LOGIN]],
  ['could-not-check', 'acct-a', [FAILED]],
  ['timeout', 'acct-a', [FAILED]],
  ['switch_failed', 'acct-a', [FAILED]],
  ['throws', 'acct-a', [FAILED]],
  ['waiting', 'acct-a', []],
  ['person_or_newer_work', 'auth:gemini-api-key', []],
  ['source_unknown', 'acct-a', []]
])('says once why a chat could not switch (%s on %s)', async (stopped, account, expected) => {
  let now = NOW
  let calls = 0
  const rig = await createCodexSwitchRig({
    now: () => now,
    accountKey: () => account,
    launchAccountId: () => account,
    switchFn: async ({ stop }) => {
      calls += 1
      if (stopped === 'throws') {
        throw new Error('switch broke')
      }
      return stop?.(stopped)
    }
  })
  await rig.limitChat()
  await rig.host.usageLimitContinue.tick()
  expect(await rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, turn)).toBe('stays')
  expect(rig.host.usageLimitContinue.switchRefusal(SESSION, turn)).toBe(expected[0])
  now += 301_000
  await eventually(async () => {
    await rig.host.usageLimitContinue.tick()
    expect(calls).toBeGreaterThan(1)
  })
  expect(await switchNotes(rig)).toEqual(expected)
})

it('revises the line when a later attempt moves the chat, and never replaces a fuller reason', async () => {
  let now = NOW
  const answers: AutomaticSwitchAdapter['switch'][] = [
    async ({ stop }) => stop?.('timeout'),
    async ({ cuts }) => ({ reasons: [{ cut: cuts[0]!, reason: 'all-paused' }] }),
    async ({ stop }) => stop?.('timeout'),
    async ({ cuts }) => ({ ...cuts[0]!, movedTo: 'B' })
  ]
  let calls = 0
  const rig = await createCodexSwitchRig({
    now: () => now,
    switchFn: (request) => answers[Math.min(calls++, 3)]!(request)
  })
  await rig.limitChat(48 * 3_600_000)
  const paused = expect.stringContaining('your other accounts are paused')
  for (const [index, expected] of [FAILED, paused, paused, 'Moved to B.'].entries()) {
    if (index === 2) {
      await rig.restart()
    }
    await eventually(async () => {
      await rig.host.usageLimitContinue.tick()
      expect(calls).toBeGreaterThan(index)
    })
    expect(await switchNotes(rig)).toEqual([expected])
    now += 301_000
  }
})

it('takes the line back when the chat follows the host to another account', async () => {
  let now = NOW
  const rig = await createCodexSwitchRig({
    now: () => now,
    targetHold: () => (now < NOW + 5_000 ? NOW + 5_000 : undefined),
    switchFn: async ({ stop }) => stop?.('timeout')
  })
  rig.moveHost()
  await rig.limitChat()
  await rig.host.usageLimitContinue.tick()
  expect(await switchNotes(rig)).toEqual([FAILED])
  await rig.restart()
  now += 21_000
  await eventually(async () => {
    await rig.host.usageLimitContinue.tick()
    expect(await switchNotes(rig)).toEqual([])
  })
})

it.each(['timeout', 'throws', 'cancel'] as const)(
  'waits for the next switch decision to write a missing line after %s',
  async (reason) => {
    let now = NOW
    let calls = 0
    const rig = await createCodexSwitchRig({
      now: () => now,
      switchFn: async ({ stop }) => {
        calls++
        if (reason === 'throws') {
          throw new Error('switch failed')
        }
        return stop?.('timeout')
      }
    })
    await rig.limitChat()
    const { journal } = await rig.host.conversation(SESSION)
    vi.spyOn(journal, 'appendItem').mockRejectedValueOnce(new Error('write failed'))
    await rig.host.usageLimitContinue.tick()
    if (reason === 'cancel') {
      const limit = { turnItemId: turn, resetsAt: NOW + 3_600_000 }
      await rig.store.cancelUsageLimitContinue(SESSION, limit)
    }
    now += 10_000
    await rig.host.usageLimitContinue.tick()
    expect(calls).toBe(1)
    expect(await switchNotes(rig)).toEqual([])
    now = NOW + (reason === 'throws' ? 60_000 : 300_000)
    await rig.host.usageLimitContinue.tick()
    expect(calls).toBe(reason === 'cancel' ? 1 : 2)
    expect(await switchNotes(rig)).toEqual(reason === 'cancel' ? [] : [FAILED])
  }
)

it('releases a closed chat whose switch notice was written only by a scoped hold', async () => {
  const rig = await createCodexSwitchRig({ switchFn: async ({ stop }) => stop?.('timeout') })
  const { usageLimitContinue } = rig.host
  await rig.limitChat()
  expect(await usageLimitContinue.awaitLimitSwitch(SESSION, turn)).toBe('stays')
  expect(usageLimitContinue.switchRefusal(SESSION, turn)).toBe(FAILED)
  await rig.host.setSessionTabVisibility(SESSION, false)
  await usageLimitContinue.tick()
  expect(usageLimitContinue.switchRefusal(SESSION, turn)).toBeUndefined()
})
