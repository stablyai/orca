import { expect, it, vi } from 'vitest'
import {
  isAutomaticSwitchingOn,
  type AutomaticSwitchPreferences
} from '#shared/settings/automatic-account-switching'
import { automaticAccountSwitchAfter } from '#shared/settings/host-owned-settings'
import { retainedStructuredAgentSessionWork } from '../../delivery/structured-agent-session-outgrown-retirement'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { claudeProviderHandle } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AutomaticSwitchAdapter } from '../../../../providers/accounts/automatic-switch-adapter'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

const RESET = NOW + 60 * 60_000
const name = 'late'
const turn = { provider: 'orca' as const, clientMessageId: name }

async function setupQuietSwitchRig(
  provider: 'claude' | 'antigravity' = 'claude',
  settings: AutomaticSwitchPreferences = { automaticAccountSwitching: true },
  now = () => NOW + 1000
) {
  let home = { variable: 'CLAUDE_CONFIG_DIR', path: '/A' }
  const selectOther = () => {
    home = { ...home, path: '/B' }
  }
  const adapter: AutomaticSwitchAdapter = {
    provider,
    label: 'Claude',
    after: () => automaticAccountSwitchAfter(settings, provider),
    idle: () => true,
    stateKey: () => 'v0',
    hasOtherAccount: () => provider === 'claude',
    switch: async ({ cuts }) => {
      selectOther()
      return { ...cuts[0], movedTo: 'B', handled: cuts }
    }
  }
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    attach: { accountHome: home },
    acquiredAccountHome: () => home,
    now,
    usageLimitAutoContinue: {
      accountWitness: () => home.path,
      isAccountSwitchingEnabled: () => true,
      isAutomaticAccountSwitchingOn: (agent) => isAutomaticSwitchingOn(settings, agent),
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      automaticSwitchAdapters: new Map([[provider, adapter]])
    }
  })
  const { host, store } = rig
  const phase = () => host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase
  await eventually(() => expect(phase()).toBe('ready'))
  host.deps.launchAccountHome = async () => home
  await host.tabs.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  const completions: string[] = []
  host.subscribeTurnCompletions({
    id: 'test-subscriber',
    includePrompts: true,
    emit: (event) => {
      if (event.type === 'completion') {
        completions.push(event.completion.turnId)
      }
    }
  })
  const fence = store.getRecord(SESSION)!.lease.runtimeFence
  const publish = async () => {
    host.collaboratorsForTests().clientDelivery.publishJournal(SESSION, journal)
    await host.collaboratorsForTests().clientDelivery.drainStatusWrites()
  }
  await journal.appendItem(
    turn,
    { kind: 'turn', turnId: name, providerTurnId: name, state: 'running', startedAt: NOW },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await publish()
  const failWithUsageLimit = async () => {
    const turnItemId = agentJournalItemKey(turn)
    // Status row lands before turn completion, matching real provider failure commits.
    await journal.appendItem(
      { provider: 'orca', clientMessageId: `${name}-limit` },
      {
        kind: 'status',
        tone: 'warning',
        ...agentSessionFailureWords(
          agentSessionFailureFact('usageLimitReached', {
            usageLimit: { resetsAt: RESET }
          }),
          { surface: 'row' }
        )
      },
      { fence, turnScope: { kind: 'turn', turnItemId } }
    )
    await journal.appendItem(
      turn,
      {
        kind: 'turn',
        turnId: name,
        providerTurnId: name,
        state: 'completed',
        outcome: 'failure',
        startedAt: NOW + 10,
        completedAt: NOW + 10
      },
      { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await publish()
    return turnItemId
  }
  const settleContinuations = async () => {
    await eventually(() => {
      if (phase() === 'starting') {
        rig.proveOpen()
      }
      expect(rig.dispatch.mock.calls.length).toBeGreaterThan(0)
    })
    for (const [{ clientMessageId }] of rig.dispatch.mock.calls) {
      await rig.settleAccepted(clientMessageId, clientMessageId)
    }
  }
  return { rig, journal, fence, selectOther, completions, failWithUsageLimit, settleContinuations }
}

it('waits for the switch when a revision invalidates the failed turn read', async () => {
  const ctx = await setupQuietSwitchRig()
  const { journal, rig } = ctx
  try {
    const fence = ctx.fence
    await appendUsageLimitedTurn(journal, { name, fence, resetsAt: RESET })
    const observer = journal.reads.observer.bind(journal.reads)
    vi.spyOn(journal.reads, 'observer').mockImplementationOnce(async (...args) => {
      const snapshot = await observer(...args)
      await journal.appendItem(
        turn,
        {
          kind: 'turn',
          turnId: name,
          providerTurnId: name,
          state: 'completed',
          outcome: 'failure',
          startedAt: NOW,
          completedAt: NOW,
          durationMs: 459
        },
        { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      return snapshot
    })
    expect(
      await rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, agentJournalItemKey(turn))
    ).toBe('moved')
  } finally {
    await rig.dispose()
  }
})

it('keeps the verdict pending when Claude saves its resume point during attribution', async () => {
  const ctx = await setupQuietSwitchRig()
  const { host, store } = ctx.rig
  try {
    const leaf = '1d8cc35c-cf72-4820-b8b3-3b92ac2ae64f'
    const restart = vi.spyOn(host.deps.adapter, 'acquire')
    const launch = host.deps.launchAccountHome!
    host.deps.launchAccountHome = async (record) => {
      host.deps.launchAccountHome = launch
      await store.updateRecord(SESSION, {
        kind: 'resume-point',
        args: {
          fence: ctx.fence,
          handle: claudeProviderHandle(record.providerHandleChain.at(-1)!.handle.nativeId, leaf),
          now: NOW + 20
        }
      })
      return launch(record)
    }
    const turn = await ctx.failWithUsageLimit()
    expect(await host.usageLimitContinue.awaitLimitSwitch(SESSION, turn)).toBe('moved')
    await ctx.settleContinuations()
    const chain = store.getRecord(SESSION)!.providerHandleChain
    expect(restart.mock.calls[0]?.[0].identity.providerHandle?.resumeCursor).toBe(leaf)
    expect(chain.at(-1)).toMatchObject({
      origin: 'resumed',
      handle: { nativeId: chain[0].handle.nativeId }
    })
    expect(ctx.completions).toEqual([])
  } finally {
    await ctx.rig.dispose()
  }
})

it('follows the selected account when its old agent retires during attribution', async () => {
  const ctx = await setupQuietSwitchRig()
  const { host } = ctx.rig
  try {
    ctx.selectOther()
    const launch = host.deps.launchAccountHome!
    host.deps.launchAccountHome = async (record) => {
      host.deps.launchAccountHome = launch
      await host.serialize(SESSION, () =>
        host.collaboratorsForTests().lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
      )
      return launch(record)
    }
    const turn = await ctx.failWithUsageLimit()
    expect(await host.usageLimitContinue.awaitLimitSwitch(SESSION, turn)).toBe('moved')
    await ctx.settleContinuations()
    expect(ctx.completions).toEqual([])
  } finally {
    await ctx.rig.dispose()
  }
})

it.each(['send', 'timeout', 'cancel'] as const)(
  'rechecks a provider hold before reporting a move (%s)',
  async (mode) => {
    let now = NOW + 1000
    const ctx = await setupQuietSwitchRig('claude', undefined, () => now)
    const { rig } = ctx
    try {
      let held = true
      let checks = 0
      rig.host.deps.adapter.holdsDispatch = () => {
        if (rig.host.deps.usageLimitAutoContinue?.accountWitness?.('claude') === '/B') {
          checks++
        }
        return held
      }
      const turnId = await ctx.failWithUsageLimit()
      const limit = rig.host.usageLimitContinue
      const decision = limit.awaitLimitSwitch(SESSION, turnId)
      await eventually(async () => {
        await limit.tick()
        expect(checks).toBeGreaterThan(1)
      })
      expect(rig.dispatch).not.toHaveBeenCalled()
      if (mode !== 'send') {
        for (let n = 0; n < 6; n++) {
          now += 10_000
          await rig.store.renewLeases([
            {
              sessionId: SESSION,
              fence: ctx.fence,
              now,
              childProbe: { outcome: 'identity-matched', matchedOn: ['held-child'] }
            }
          ])
        }
        await limit.tick()
        expect(await decision).toBe('held')
        if (mode === 'cancel') {
          await limit.cancel({ sessionId: SESSION, turnItemId: turnId, resetsAt: RESET })
          expect(await limit.noticeAt(SESSION, turnId)).toBeUndefined()
          return
        }
        expect(rig.dispatch).not.toHaveBeenCalled()
      }
      held = false
      await limit.tick()
      if (mode !== 'timeout') {
        expect(await decision).toBe('moved')
      }
      await ctx.settleContinuations()
      expect(rig.dispatch).toHaveBeenCalledTimes(1)
    } finally {
      await rig.dispose()
    }
  }
)

it('publishes the finish and reset time while a schedule defers the switch verdict', async () => {
  const ctx = await setupQuietSwitchRig('antigravity')
  const { host, store } = ctx.rig
  try {
    const record = store.getRecord(SESSION)!
    vi.spyOn(store, 'getRecord').mockReturnValue({ ...record, provider: 'antigravity' })
    host.deps.adapter.usageLimitWork = () => ({ command: false, schedule: true })
    const id = await ctx.failWithUsageLimit()
    const verdict = host.usageLimitContinue.awaitLimitSwitch(SESSION, id)
    await host.usageLimitContinue.tick()
    expect(host.readStatusSummary(SESSION)).toMatchObject({
      status: 'idle',
      usageLimitContinue: { state: 'scheduled', resetsAt: RESET }
    })
    expect(ctx.completions).toEqual([name])
    expect(await Promise.race([verdict, 'pending'])).toBe('pending')
  } finally {
    await ctx.rig.dispose()
  }
})

it('leaves an opted-out schedule alone while another provider switches', async () => {
  const settings = {
    automaticAccountSwitching: true,
    automaticAccountSwitchingByProvider: { antigravity: false }
  }
  const scheduled = await setupQuietSwitchRig('antigravity', settings)
  const { host, store } = scheduled.rig
  try {
    const record = store.getRecord(SESSION)!
    vi.spyOn(store, 'getRecord').mockReturnValue({ ...record, provider: 'antigravity' })
    host.deps.adapter.usageLimitWork = () => ({ command: false, schedule: true })
    const { sessions, clientDelivery } = host.collaboratorsForTests()
    const work = retainedStructuredAgentSessionWork(
      {
        deps: host.deps,
        sessions,
        childWorkOpen: clientDelivery.childWorkOpen,
        readChildWork: clientDelivery.readChildWork
      },
      SESSION
    )
    const id = await scheduled.failWithUsageLimit()
    await host.usageLimitContinue.tick()
    expect([work.holdsAccountSwitch?.(), work.nonAgentChildWorkOpen?.(true)]).toEqual([true, true])
    expect(await host.usageLimitContinue.awaitLimitSwitch(SESSION, id)).toBeNull()
    expect(scheduled.completions).toEqual([name])
  } finally {
    await scheduled.rig.dispose()
  }
  const other = await setupQuietSwitchRig('claude', settings)
  try {
    const id = await other.failWithUsageLimit()
    expect(await other.rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, id)).toBe('moved')
  } finally {
    await other.rig.dispose()
  }
})

it.each(['before', 'during'])('ends the wait for a switch in a chat paused %s it', async (when) => {
  const ctx = await setupQuietSwitchRig()
  const { host } = ctx.rig
  let paused = when === 'before'
  host.deps.chatPaused = () => paused
  const adapter = host.deps.usageLimitAutoContinue!.automaticSwitchAdapters!.get('claude')!
  const move = adapter.switch
  vi.spyOn(adapter, 'switch').mockImplementation((args) => {
    paused = true
    return move(args)
  })
  try {
    const turn = await ctx.failWithUsageLimit()
    const settled = vi.fn()
    void host.usageLimitContinue.awaitLimitSwitch(SESSION, turn).then(settled)
    await eventually(async () => {
      await host.usageLimitContinue.tick()
      expect(settled).toHaveBeenCalledTimes(1)
    })
    expect(ctx.rig.dispatch).not.toHaveBeenCalled()

    // The switch itself stands: Resume sends the turn on.
    paused = false
    await host.usageLimitContinue.tick()
    await ctx.settleContinuations()
    expect(ctx.rig.dispatch).toHaveBeenCalledTimes(1)
  } finally {
    await ctx.rig.dispose()
  }
})
