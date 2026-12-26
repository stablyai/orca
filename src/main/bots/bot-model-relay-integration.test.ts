import { afterEach, describe, expect, it } from 'vitest'
import { makeTestBot } from './core/bot.test-fixture'
import { BotModelRelayController } from './bot-model-relay-controller'
import { BotModelRelayStore } from './bot-model-relay-store'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { BotModelRelay, RelaySlot } from '#shared/bots/bot-model-relay'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { appendFailedTurn } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'

const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

type FailureFact = ReturnType<typeof agentSessionFailureFact>

const twoSlotBackups: BotModelRelay['backups'] = [
  {
    slot: 2,
    enabled: true,
    agent: 'codex',
    launch: { model: 'gpt-6.2-sol', options: { effort: 'high' } }
  }
]

const threeSlotBackups: BotModelRelay['backups'] = [
  ...twoSlotBackups,
  {
    slot: 3,
    enabled: true,
    agent: 'claude',
    launch: { model: 'claude-sonnet-5-5', options: { effort: 'medium' } }
  }
]

let rig: QueuedMessageTestRig | undefined
let controller: BotModelRelayController | undefined

afterEach(async () => {
  controller?.dispose()
  controller = undefined
  await rig?.dispose()
  rig = undefined
})

type RelayHarness = {
  current: QueuedMessageTestRig
  controller: BotModelRelayController
  bot: ReturnType<typeof makeTestBot>
  now: () => number
  setNow: (next: number) => void
  emitCompletion: (event: unknown) => void
  emitFailure: (turnId: string, failure: FailureFact, at?: number) => void
  emitSuccess: (turnId: string, at?: number) => void
  activeSlotChanges: { botId: string; from: RelaySlot; to: RelaySlot }[]
  ownerNotices: { botId: string; failures: { slot: RelaySlot; reason: string }[] }[]
}

async function createRelayRig(
  options: { backups?: BotModelRelay['backups'] } = {}
): Promise<RelayHarness> {
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    location: {
      ...HOST_TEST_LOCATION,
      workspaceId: folderWorkspaceKey('w1'),
      workspaceKind: 'folder'
    },
    hostDeps: {
      resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeHome)
    }
  })
  rig = current
  let emit: ((event: unknown) => void) | undefined
  // Uses the real host for send, journal, provider switch commit and work; only injects completion
  // edges because the synthetic provider fixture does not emit provider turn-completion frames.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forwards every host member the controller uses to the real host.
  const hostProxy = {
    deps: current.host.deps,
    subscribeTurnCompletions: (subscriber: { emit: (event: unknown) => void }) => {
      emit = subscriber.emit
      return () => {
        if (emit === subscriber.emit) {
          emit = undefined
        }
      }
    },
    send: (...args: Parameters<StructuredAgentSessionHost['send']>) => current.host.send(...args),
    journalReads: (id: string) => current.host.journalReads(id),
    conversation: (id: string) => current.host.conversation(id),
    currentWork: (id: string) => current.host.currentWork(id)
  } as unknown as StructuredAgentSessionHost
  const bot = makeTestBot({
    id: 'relay-bot',
    agent: 'claude',
    launch: { model: 'claude-opus-4-8' },
    folderWorkspaceId: 'w1',
    modelRelay: {
      enabled: true,
      backups: options.backups ?? twoSlotBackups
    }
  })
  const activeSlotChanges: RelayHarness['activeSlotChanges'] = []
  const ownerNotices: RelayHarness['ownerNotices'] = []
  const store = new BotModelRelayStore({
    read: () => null,
    write: async () => {}
  })
  let clock = 1_700_000_000_000
  controller = new BotModelRelayController({
    bots: () => [bot],
    store,
    host: () => hostProxy,
    notifyOwner: (notifiedBot, failures) => {
      ownerNotices.push({
        botId: notifiedBot.id,
        failures: failures.map((entry) => ({ slot: entry.slot, reason: entry.reason }))
      })
    },
    onStateChanged: () => {},
    onActiveSlotChanged: (botId, from, to) => {
      activeSlotChanges.push({ botId, from, to })
    },
    now: () => clock,
    tickMs: 60 * 60_000,
    log: () => {}
  })
  controller.start()
  const emitCompletion = (event: unknown): void => emit?.(event)
  const location = () => current.store.getRecord(SESSION)!.location
  const emitFailure = (turnId: string, failure: FailureFact, at = clock): void => {
    emitCompletion({
      type: 'completion',
      completion: {
        scope: location(),
        sessionId: SESSION,
        turnId,
        outcome: 'failure',
        completedAt: at,
        failure
      }
    })
  }
  const emitSuccess = (turnId: string, at = clock): void => {
    emitCompletion({
      type: 'completion',
      completion: {
        scope: location(),
        sessionId: SESSION,
        turnId,
        outcome: 'success',
        completedAt: at
      }
    })
  }
  return {
    current,
    controller,
    bot,
    now: () => clock,
    setNow: (next: number) => {
      clock = next
    },
    emitCompletion,
    emitFailure,
    emitSuccess,
    activeSlotChanges,
    ownerNotices
  }
}

async function readySession(current: QueuedMessageTestRig): Promise<void> {
  await eventually(() =>
    expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await current.host.setSessionTabVisibility(SESSION, true)
}

function turnIdentity(provider: string, turnId: string) {
  return provider === 'claude'
    ? { provider: 'claude' as const, sessionId: 'claude-test-thread', uuid: turnId }
    : { provider: 'codex' as const, threadId: HOST_TEST_THREAD, turnId, ordinal: 0 }
}

async function appendFailedRelayTurn(
  current: QueuedMessageTestRig,
  turnId: string,
  failure: FailureFact,
  userItemId?: string
): Promise<void> {
  const record = current.store.getRecord(SESSION)!
  const { journal } = await current.host.conversation(SESSION)
  const at = 1_700_000_000_000
  await journal.appendItem(
    { provider: 'orca', clientMessageId: `relay-status-${turnId}` },
    { kind: 'status', ...agentSessionFailureWords(failure, { surface: 'row' }) },
    { fence: record.lease.runtimeFence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await journal.appendItem(
    turnIdentity(record.provider, turnId),
    {
      kind: 'turn',
      turnId,
      state: 'completed',
      outcome: 'failure',
      startedAt: at,
      completedAt: at,
      ...(userItemId ? { userItemId } : {})
    },
    { fence: record.lease.runtimeFence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

async function appendSuccessTurn(
  current: QueuedMessageTestRig,
  turnId: string,
  userItemId: string
): Promise<void> {
  const record = current.store.getRecord(SESSION)!
  const { journal } = await current.host.conversation(SESSION)
  const at = 1_700_000_000_000
  await journal.appendItem(
    turnIdentity(record.provider, turnId),
    {
      kind: 'turn',
      turnId,
      state: 'completed',
      outcome: 'success',
      startedAt: at,
      completedAt: at,
      userItemId
    },
    { fence: record.lease.runtimeFence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

function dispatchedText(call: {
  body: { blocks: readonly { type: string; text?: string }[] }
}): string {
  return call.body.blocks
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map((block) => block.text ?? '')
    .join('\n')
}

async function settleDispatch(
  current: QueuedMessageTestRig,
  index: number
): Promise<{ clientMessageId: string; turnId: string }> {
  const call = current.dispatch.mock.calls[index]![0]
  const record = current.store.getRecord(SESSION)!
  await current.host.settleLateDispatch({
    sessionId: SESSION,
    clientMessageId: call.clientMessageId,
    providerIdentity: turnIdentity(record.provider, `relay-settled-${index + 1}`)
  })
  return { clientMessageId: call.clientMessageId, turnId: `relay-turn-${index + 1}` }
}

async function waitForSessionIdle(current: QueuedMessageTestRig): Promise<void> {
  await eventually(async () => {
    const work = await current.host.currentWork(SESSION)
    expect(work?.working() ?? false).toBe(false)
    expect(work?.activeTurn() ?? null).toBeNull()
  })
}

async function historyHasText(current: QueuedMessageTestRig, text: string): Promise<boolean> {
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!page.ok) {
    return false
  }
  return page.page.items.some(
    (item) =>
      item.body.kind === 'status' &&
      typeof item.body.text === 'string' &&
      item.body.text.includes(text)
  )
}

describe('bot model relay on the real structured chat host', () => {
  it('switches a real session from Claude to Codex on a usage limit and continues in place without duplicate dispatch', async () => {
    const { current, controller: relayController, bot, now, emitFailure } = await createRelayRig()
    await readySession(current)
    const failure = agentSessionFailureFact('usageLimitReached', {
      usageLimit: { resetsAt: now() + 60_000 }
    })
    await appendFailedRelayTurn(current, 'failed-turn', failure)
    emitFailure('failed-turn', failure)

    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(1))
    const call = current.dispatch.mock.calls[0]![0]
    expect(dispatchedText(call)).toContain('Continue the current task')
    expect(call.executionOptions?.model).toBe('gpt-6.2-sol')
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    await eventually(() => {
      expect(relayController.read(bot.id).state.activeSlot).toBe(2)
    })
    const state = relayController.read(bot.id).state
    expect(state.cooldowns?.['1']?.reason).toBe('usage_limit')
    expect(state.cooldowns?.['1']!.until).toBeGreaterThan(now())
    expect(state.history[0]).toMatchObject({ from: 1, to: 2, reason: 'usage_limit', actor: 'auto' })
    expect(await historyHasText(current, 'Model relay:')).toBe(true)

    // A repeated completion signal for the same failed turn never sends another continuation.
    emitFailure('failed-turn', failure)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(current.dispatch.mock.calls).toHaveLength(1)
  })

  it('switches back only after both the task completes and Model 1 recovers (task first)', async () => {
    const {
      current,
      controller: relayController,
      bot,
      now,
      setNow,
      emitFailure,
      emitSuccess,
      activeSlotChanges
    } = await createRelayRig()
    await readySession(current)
    const resetsAt = now() + 1_500
    const failure = agentSessionFailureFact('usageLimitReached', {
      usageLimit: { resetsAt }
    })
    await appendFailedRelayTurn(current, 'turn-1', failure)
    emitFailure('turn-1', failure)
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(1))
    const continuation = await settleDispatch(current, 0)
    await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('codex'))

    await appendSuccessTurn(
      current,
      continuation.turnId,
      agentJournalSubmissionKey(continuation.clientMessageId)
    )
    await waitForSessionIdle(current)
    emitSuccess(continuation.turnId)
    await eventually(() =>
      expect(relayController.read(bot.id).state.switchback?.completedAt).toBeDefined()
    )
    expect(relayController.read(bot.id).state.activeSlot).toBe(2)
    expect(relayController.read(bot.id).state.cooldowns?.['1']).toBeDefined()
    await relayController.tick()
    expect(relayController.read(bot.id).state.activeSlot).toBe(2)

    setNow(resetsAt + 200)
    await relayController.tick()
    await eventually(() => expect(relayController.read(bot.id).state.activeSlot).toBe(1))
    const state = relayController.read(bot.id).state
    expect(state.switchback).toBeUndefined()
    expect(state.history[0]).toMatchObject({ from: 2, to: 1, reason: 'switchback', actor: 'auto' })
    expect(activeSlotChanges).toContainEqual({ botId: bot.id, from: 2, to: 1 })
    expect(await historyHasText(current, 'switched back to Model 1')).toBe(true)
    expect(current.dispatch.mock.calls).toHaveLength(1)
  })

  it('switches back when Model 1 recovers first and the task completes later', async () => {
    const {
      current,
      controller: relayController,
      bot,
      now,
      setNow,
      emitFailure,
      emitSuccess,
      activeSlotChanges
    } = await createRelayRig()
    await readySession(current)
    const resetsAt = now() + 800
    const failure = agentSessionFailureFact('usageLimitReached', {
      usageLimit: { resetsAt }
    })
    await appendFailedRelayTurn(current, 'turn-1', failure)
    emitFailure('turn-1', failure)
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(1))
    const continuation = await settleDispatch(current, 0)
    await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('codex'))

    setNow(resetsAt + 150)
    await relayController.tick()
    const recovered = relayController.read(bot.id).state
    expect(recovered.activeSlot).toBe(2)
    expect(recovered.cooldowns?.['1']).toBeUndefined()
    expect(recovered.switchback?.completedAt).toBeUndefined()
    expect(await historyHasText(current, 'Model 1 is available again')).toBe(true)

    await appendSuccessTurn(
      current,
      continuation.turnId,
      agentJournalSubmissionKey(continuation.clientMessageId)
    )
    await waitForSessionIdle(current)
    emitSuccess(continuation.turnId)
    await eventually(() => expect(relayController.read(bot.id).state.activeSlot).toBe(1))
    const state = relayController.read(bot.id).state
    expect(state.switchback).toBeUndefined()
    expect(state.history[0]).toMatchObject({ from: 2, to: 1, reason: 'switchback', actor: 'auto' })
    expect(activeSlotChanges).toContainEqual({ botId: bot.id, from: 2, to: 1 })
    expect(current.dispatch.mock.calls).toHaveLength(1)
  })

  it('stops after all three slots fail, notifies once, and retries slot 1 on confirmation', async () => {
    const {
      current,
      controller: relayController,
      bot,
      now,
      emitFailure,
      ownerNotices
    } = await createRelayRig({ backups: threeSlotBackups })
    await readySession(current)

    const first = agentSessionFailureFact('usageLimitReached', {
      usageLimit: { resetsAt: now() + 60_000 }
    })
    await appendFailedRelayTurn(current, 'turn-1', first)
    emitFailure('turn-1', first)
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(1))
    expect(current.dispatch.mock.calls[0]![0].executionOptions?.model).toBe('gpt-6.2-sol')
    const firstContinuation = await settleDispatch(current, 0)
    await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('codex'))

    const second = agentSessionFailureFact('providerUnavailable')
    await appendFailedRelayTurn(
      current,
      firstContinuation.turnId,
      second,
      agentJournalSubmissionKey(firstContinuation.clientMessageId)
    )
    emitFailure(firstContinuation.turnId, second)
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(2))
    expect(current.dispatch.mock.calls[1]![0].executionOptions?.model).toBe('claude-sonnet-5-5')
    const secondContinuation = await settleDispatch(current, 1)
    await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('claude'))

    const third = agentSessionFailureFact('providerExited')
    await appendFailedRelayTurn(
      current,
      secondContinuation.turnId,
      third,
      agentJournalSubmissionKey(secondContinuation.clientMessageId)
    )
    emitFailure(secondContinuation.turnId, third)
    await eventually(() => expect(relayController.read(bot.id).state.halted).toBeDefined())
    expect(current.dispatch.mock.calls).toHaveLength(2)
    const halted = relayController.read(bot.id).state
    expect(halted.halted?.failures.map((entry) => entry.slot)).toEqual([1, 2, 3])
    expect(Object.keys(halted.cooldowns ?? {}).sort()).toEqual(['1', '2', '3'])
    expect(ownerNotices).toHaveLength(1)
    expect(await historyHasText(current, 'Model relay stopped')).toBe(true)

    // Repeated completion while halted stays idempotent.
    emitFailure(secondContinuation.turnId, third)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(current.dispatch.mock.calls).toHaveLength(2)
    expect(ownerNotices).toHaveLength(1)

    const retried = await relayController.switchSlot(bot.id, 1)
    expect(retried.state.activeSlot).toBe(1)
    expect(retried.state.halted).toBeUndefined()
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(3))
    expect(current.dispatch.mock.calls[2]![0].executionOptions?.model).toBe('claude-opus-4-8')
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await historyHasText(current, 'retrying Model 1')).toBe(true)
    emitFailure(secondContinuation.turnId, third)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(current.dispatch.mock.calls).toHaveLength(3)
  })

  it('leaves an ordinary provider failure to the normal error path', async () => {
    const { current, emitFailure } = await createRelayRig()
    await readySession(current)
    const record = current.store.getRecord(SESSION)!
    const { journal } = await current.host.conversation(SESSION)
    const failure = agentSessionFailureFact('providerResponseFailed', {
      detail: { text: 'the model refused this request', audience: 'person' }
    })
    await appendFailedTurn(
      journal,
      { fence: record.lease.runtimeFence, name: 'ordinary-failure' },
      failure
    )
    emitFailure('ordinary-failure', failure)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(current.dispatch.mock.calls).toHaveLength(0)
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
  })
})
