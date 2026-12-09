import { afterEach, expect, it } from 'vitest'
import type { AgentSessionTurnCompletionEvent } from '../../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../../providers/accounts/automatic-switch-adapter'
import type { StructuredAgentSessionRequestFailure } from '../../observations/structured-agent-session-request-failures'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { agentSessionMessagePayload } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionJournal } from '../../../agent-session-journal/journal-store'
import { readTestJournalSnapshot } from '../../../agent-session-journal/journal-observation.test-support'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'

/** A running turn ended by its account's limit: the limit row lands first, as providers commit it. */
async function endOnUsageLimit(
  journal: AgentSessionJournal,
  fence: number,
  name: string,
  at: number,
  resetsAt: number | null
): Promise<string> {
  const turn = { provider: 'orca' as const, clientMessageId: name }
  const turnItemId = agentJournalItemKey(turn)
  await journal.appendItem(
    { provider: 'orca', clientMessageId: `${name}-limit` },
    {
      kind: 'status',
      ...agentSessionFailureWords(
        agentSessionFailureFact('usageLimitReached', {
          usageLimit: resetsAt === null ? {} : { resetsAt }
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
      startedAt: at,
      completedAt: at
    },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  return turnItemId
}

const HOME_A = { variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/orca-quiet-a' }
const HOME_B = { variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/orca-quiet-b' }
let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

/** A visible Claude chat with continue-after-limit and automatic switching on. */
async function quietSwitchChat(
  options: { switching?: () => boolean; continuing?: () => boolean; startAt?: number } = {}
) {
  let clock = options.startAt ?? NOW
  let launchHome = HOME_A
  let switchHandler: AutomaticSwitchAdapter['switch'] = async () => undefined
  const adapter: AutomaticSwitchAdapter = {
    provider: 'claude',
    label: 'Claude',
    after: () => 0,
    idle: () => true,
    stateKey: () => 'v0',
    switch: (request) => switchHandler(request)
  }
  const failures: StructuredAgentSessionRequestFailure[] = []
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    attach: { accountHome: HOME_A },
    acquiredAccountHome: () => HOME_A,
    now: () => clock,
    onRequestFailure: (failure) => failures.push(failure),
    hostDeps: { launchAccountHome: async () => launchHome },
    usageLimitAutoContinue: {
      isAccountSwitchingEnabled: options.switching ?? (() => true),
      isEnabled: options.continuing ?? (() => true),
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      automaticSwitchAdapters: new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
        ['claude', adapter]
      ])
    }
  })
  const { host, store } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await store.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  const completions: string[] = []
  const running: boolean[] = []
  host.subscribeTurnCompletions({
    id: 'quiet-switch-test',
    onObserved: (_id, now) => void running.push(now),
    emit: (event: AgentSessionTurnCompletionEvent) => {
      if (event.type === 'completion') {
        completions.push(`${event.completion.turnId}:${event.completion.outcome}`)
      }
    }
  })
  const fence = () => store.getRecord(SESSION)!.lease.runtimeFence
  const publish = async () => {
    host.collaboratorsForTests().clientDelivery.publishJournal(SESSION, journal)
    await host.collaboratorsForTests().clientDelivery.drainStatusWrites()
    // The failure source reads the cut once before it parks or delivers.
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return {
    host,
    journal,
    completions,
    failures,
    running,
    advance: (ms: number) => void (clock += ms),
    moveAccount: () => void (launchHome = HOME_B),
    setSwitch: (fn: AutomaticSwitchAdapter['switch']) => void (switchHandler = fn),
    publish,
    summary: () => host.readStatusSummary(SESSION),
    continuationTurn: async () => {
      const resume = (await readTestJournalSnapshot(journal)).items.find(
        ({ body }) =>
          body.kind === 'message' &&
          body.blocks.some(
            (b) => b.type === 'text' && b.text === NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE
          )
      )!
      const turn = { provider: 'orca' as const, clientMessageId: 'continued' }
      await journal.appendItem(
        turn,
        {
          kind: 'turn',
          turnId: 'continued',
          providerTurnId: 'continued',
          state: 'completed',
          outcome: 'success',
          startedAt: clock,
          completedAt: clock,
          userItemId: resume.itemId
        },
        { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      return agentJournalItemKey(turn)
    },
    continues: async () =>
      (await readTestJournalSnapshot(journal)).items.filter(
        ({ body }) =>
          body.kind === 'message' &&
          body.blocks.some(
            (b) => b.type === 'text' && b.text === NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE
          )
      ).length,
    startTurn: async (name: string) => {
      await journal.appendItem(
        { provider: 'orca', clientMessageId: name },
        { kind: 'turn', turnId: name, providerTurnId: name, state: 'running', startedAt: clock },
        { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      await publish()
    },
    fail: async (name: string, resetsAt: number | null) => {
      const turnItemId = await endOnUsageLimit(journal, fence(), name, clock, resetsAt)
      await publish()
      return turnItemId
    }
  }
}

for (const reset of ['known', 'unknown'] as const) {
  it(`keeps a limit failure quiet until its continuation on the next account is admitted (${reset} reset)`, async () => {
    const chat = await quietSwitchChat()
    await chat.startTurn('limited')
    const turnItemId = await chat.fail('limited', reset === 'known' ? NOW + 3 * 3_600_000 : null)
    // Status stays the truth: idle and failed, today's continue state, plus the display-only hold.
    expect(chat.summary()).toMatchObject({
      status: 'idle',
      turnOutcome: 'failure',
      usageLimitSwitchHold: { turnItemId }
    })
    expect(chat.completions).toEqual([])
    expect(chat.failures).toEqual([])
    chat.setSwitch(async ({ cuts }) => {
      chat.moveAccount()
      return { ...cuts[0], movedTo: 'next@example.test', handled: cuts }
    })
    // The next 10 s pass switches; the account change wakes the one after it.
    chat.advance(10_000)
    await chat.host.usageLimitContinue.tick()
    await chat.host.usageLimitContinue.tick()
    expect(chat.summary()?.usageLimitSwitchHold).toEqual({ turnItemId })
    chat.advance(20_000)
    await chat.host.usageLimitContinue.tick()
    expect(await chat.continues()).toBe(1)
    await chat.publish()
    expect(chat.summary()?.usageLimitSwitchHold).toBeUndefined()
    // The held turn's end is never announced; the continuation's own end is news of its own.
    expect(chat.completions.filter((c) => c.startsWith('limited:'))).toEqual([])
    expect(chat.failures.filter((f) => f.id === turnItemId)).toEqual([])
    // A bot's handoff carried by the cut turn is answered by its continuation's end.
    const continued = await chat.continuationTurn()
    expect(await chat.journal.reads.usageLimitContinuedTurn(continued)).toBe(turnItemId)
    expect(await chat.journal.reads.usageLimitContinuedTurn(turnItemId)).toBeNull()
  })
}

it('delivers the failure and its completion once when no other account takes the turn, and never holds it again', async () => {
  const chat = await quietSwitchChat()
  chat.setSwitch(async ({ cuts }) => ({ reasons: [{ cut: cuts[0], reason: 'no-other-account' }] }))
  await chat.startTurn('stays')
  const turnItemId = await chat.fail('stays', NOW + 3_600_000)
  expect(chat.failures).toEqual([])
  // A question's taker reads as still at work while held, so its asker hears nothing yet.
  expect(chat.running.at(-1)).toBe(true)
  await chat.host.usageLimitContinue.tick()
  await eventually(() => expect(chat.completions).toEqual(['stays:failure']))
  expect(chat.failures.map((f) => [f.kind, f.id])).toEqual([['turn', turnItemId]])
  expect(chat.running.at(-1)).toBe(false)
  await chat.publish()
  await chat.host.usageLimitContinue.tick()
  expect(chat.summary()).toMatchObject({ status: 'idle', turnOutcome: 'failure' })
  expect(chat.summary()?.usageLimitSwitchHold).toBeUndefined()
  expect(chat.completions).toEqual(['stays:failure'])
  expect(chat.failures).toHaveLength(1)
})

it('releases a moved chat on the next pass once its continuation is cancelled', async () => {
  const chat = await quietSwitchChat()
  chat.setSwitch(async ({ cuts }) => {
    chat.moveAccount()
    return { ...cuts[0], movedTo: 'next@example.test', handled: cuts }
  })
  await chat.startTurn('cancelled')
  const turnItemId = await chat.fail('cancelled', NOW + 3_600_000)
  await chat.host.usageLimitContinue.tick()
  expect(chat.failures).toEqual([])
  await chat.host.usageLimitContinue.cancel({
    sessionId: SESSION,
    turnItemId,
    resetsAt: NOW + 3_600_000
  })
  await chat.host.usageLimitContinue.tick()
  await eventually(() => expect(chat.completions).toEqual(['cancelled:failure']))
  expect(chat.failures).toHaveLength(1)
})

it("delivers the held failure at once when the person's own message is admitted", async () => {
  const chat = await quietSwitchChat()
  await chat.startTurn('superseded')
  await chat.fail('superseded', NOW + 3_600_000)
  expect(chat.failures).toEqual([])
  const sent = rig!.send('do something else')
  expect(await sent.result).toMatchObject({ ok: true })
  expect(chat.failures).toHaveLength(1)
  // Its completion too, though the chat has moved on to the new message.
  expect(chat.completions).toEqual(['superseded:failure'])
})

it("settles quietly when the person's own Continue takes the held turn on", async () => {
  const chat = await quietSwitchChat()
  await chat.startTurn('resumed')
  const turnItemId = await chat.fail('resumed', NOW + 3_600_000)
  const body = hostTestMessage(NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE)
  const fields = {
    body: agentSessionMessagePayload(body),
    usageLimitContinuationOfTurnItemId: turnItemId
  }
  const sent = await chat.host.send(QUEUED_RIG_CALLER, {
    envelope: rig!.envelope(fields, 'agentSession.send', hostTestOperationId()),
    ...fields,
    body,
    userSend: true
  })
  expect(sent).toMatchObject({ ok: true })
  await chat.host.usageLimitContinue.tick()
  await chat.publish()
  expect(chat.failures.filter((f) => f.id === turnItemId)).toEqual([])
  expect(chat.completions.filter((c) => c.startsWith('resumed:'))).toEqual([])
})

it('reads a held failure again from the journal when its chat closed before release', async () => {
  const chat = await quietSwitchChat()
  await chat.startTurn('closed')
  const turnItemId = await chat.fail('closed', NOW + 3_600_000)
  await rig!.store.setSessionTabVisibility(SESSION, false)
  await chat.host.close(SESSION, 'user-close')
  await chat.host.usageLimitContinue.tick()
  await eventually(() => expect(chat.failures.map((f) => f.id)).toEqual([turnItemId]))
  expect(await chat.failures[0].read()).toBeTruthy()
})

it('holds nothing with switching off: the failure and its completion arrive as the turn ends', async () => {
  const chat = await quietSwitchChat({ switching: () => false })
  await chat.startTurn('off')
  await chat.fail('off', NOW + 3_600_000)
  expect(chat.summary()?.usageLimitSwitchHold).toBeUndefined()
  expect(chat.completions).toEqual(['off:failure'])
  expect(chat.failures).toHaveLength(1)
})

it('replays a failure that ended before this process once, whenever the sweep first reads it', async () => {
  // Continue-after-limit was turned off since: the failure a quit held is still owed.
  const chat = await quietSwitchChat({ startAt: NOW + 60_000, continuing: () => false })
  await chat.host.usageLimitContinue.tick()
  await chat.journal.appendItem(
    { provider: 'orca', clientMessageId: 'before-quit' },
    { kind: 'turn', turnId: 'before-quit', providerTurnId: 'before-quit', state: 'running' },
    {
      fence: rig!.store.getRecord(SESSION)!.lease.runtimeFence,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  )
  const fence = rig!.store.getRecord(SESSION)!.lease.runtimeFence
  const turnItemId = await endOnUsageLimit(chat.journal, fence, 'before-quit', NOW, NOW + 3_600_000)
  // A cut older than this process is never held: its failure goes out as it ends.
  await chat.publish()
  expect(chat.summary()?.usageLimitSwitchHold).toBeUndefined()
  const live = chat.failures.length
  await chat.host.usageLimitContinue.tick()
  await eventually(() => expect(chat.failures).toHaveLength(live + 1))
  expect(chat.failures.at(-1)).toMatchObject({ kind: 'turn', id: turnItemId, outcome: 'failure' })
  expect(await chat.failures.at(-1)!.read()).toBeTruthy()
  await chat.host.usageLimitContinue.tick()
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(chat.failures).toHaveLength(live + 1)
})
