import { afterEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHostDeps } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  appendRunningTurn,
  appendUsageLimitedTurn
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import type { UsageLimitFallbackEntry } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-fallback-types'
import { moveBotChatOffUnresponsiveAgent } from './bot-agent-fallback'
import { BOT_CHAT_STALL_MS } from './bot-chat-stall-watch'
import { createBotHungTurns } from './bot-hung-turns'
import { markChatClosingOnItsOwnTurn } from './runs/bot-run-chat-own-close'
import { watchBotTurnEnds } from './runs/bot-run-turn-watch'

const RESET = NOW + 6 * 60 * 60_000

const SONNET: UsageLimitFallbackEntry = { agent: 'claude', model: 'sonnet' }

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await rig?.dispose()
})

/** A bot chat on claude opus with fallback entries `entries`, and the message a run sent it. */
async function botRun(entries: readonly UsageLimitFallbackEntry[], autoContinue = true) {
  const moves: string[] = []
  const begun = new Map<string, string>()
  const recorded = new Map<string, string>()
  const fallback: StructuredAgentSessionHostDeps['usageLimitProviderFallback'] = {
    candidates: () => [...entries],
    begin: (_id, _to, clientMessageId, _from, turnItemId) => {
      moves.push(clientMessageId)
      begun.set(clientMessageId, turnItemId!)
    },
    sent: (_record, clientMessageId) => recorded.set(begun.get(clientMessageId)!, clientMessageId),
    abort: () => {},
    movedOn: (_record, turnItemId) => recorded.get(turnItemId)
  }
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    // What the bots' failed-request hook calls.
    onRequestFailure: (failure) => void moveBotChatOffUnresponsiveAgent(failure, rig!.host),
    usageLimitAutoContinue: {
      isEnabled: () => autoContinue,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    },
    hostDeps: {
      usageLimitProviderFallback: fallback
    }
  })
  const { host, store } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await store.setSessionTabVisibility(SESSION, true)
  await store.replaceSessionOptions({
    sessionId: SESSION,
    fence: store.getConversation(SESSION)!.currentFence,
    options: { model: 'opus' },
    now: NOW
  })
  const { journal } = await host.conversation(SESSION)
  const id = await rig.workingSend()
  await rig.settleAccepted(id, 'run-item')
  const userItemId = (await journal.reads.submission(id))!.providerItemId!
  const fence = () => store.getRecord(SESSION)!.lease.runtimeFence
  const watched = (waitForBackgroundWork = false) => {
    const current = rig!.host
    const watch = watchBotTurnEnds(current, {
      waitForBackgroundWork,
      followsLimit: current,
      fallbackWait: { recheckMs: 20 }
    })
    const ended = watch.next({ sessionId: SESSION, clientMessageId: id, fingerprint: '' })
    return { watch, ended }
  }
  return { host, store, journal, moves, userItemId, fence, watched }
}

/** A run whose turn hit its usage limit. */
async function limitedRun(...args: Parameters<typeof botRun>) {
  const run = await botRun(...args)
  const { journal, userItemId, fence } = run
  await appendUsageLimitedTurn(journal, { fence: fence(), resetsAt: RESET, userItemId })
  return { ...run, ...run.watched() }
}

/** The fallback agent finishes the turn of the move `move`. */
async function finishMovedTurn(move: string, end: object = { outcome: 'success' }) {
  await rig!.settleAccepted(move, 'moved')
  const { journal } = await rig!.host.conversation(SESSION)
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'moved-turn' },
    {
      kind: 'turn',
      turnId: 'moved-turn',
      userItemId: agentJournalSubmissionKey(move),
      state: 'completed',
      startedAt: NOW,
      completedAt: NOW,
      ...end
    },
    {
      fence: rig!.store.getRecord(SESSION)!.lease.runtimeFence,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  )
}

it.each([
  ['ends with the fallback agent’s turn', false],
  ['succeeds when the fallback agent’s turn closes its own chat', true]
])('a bot run whose turn hit its usage limit %s', async (_name, closesChat) => {
  const { host, watch, ended, moves } = await limitedRun([SONNET])
  await host.usageLimitContinue.tick()
  await eventually(() => expect(moves).toHaveLength(1))
  if (closesChat) {
    markChatClosingOnItsOwnTurn(SESSION)
  }
  await finishMovedTurn(moves[0]!, closesChat ? { state: 'interrupted' } : undefined)
  await expect(ended).resolves.toMatchObject({ outcome: 'success' })
  watch.dispose()
})

it('a bot run with no fallback agent and no automatic continue ends on its usage limit', async () => {
  const { watch, ended } = await limitedRun([], false)
  await expect(ended).resolves.toMatchObject({ outcome: 'failure' })
  watch.dispose()
})

/** The run's agent crashes in the middle of its turn. */
async function crash(run: Awaited<ReturnType<typeof botRun>>) {
  const { journal, userItemId, fence } = run
  await appendRunningTurn(journal, { fence: fence(), name: 'run-turn', userItemId })
  return agentExit(run)
}

function agentExit({ host }: Awaited<ReturnType<typeof botRun>>) {
  const child = host.collaboratorsForTests().sessions.get(SESSION)!.child!
  return () =>
    host.handleAdapterEvent({
      type: 'ended',
      sessionId: SESSION,
      fence: child.fence,
      acquisitionGeneration: child.generation!,
      cause: 'unexpected-exit',
      reason: 'agent process exited unexpectedly'
    })
}

it.each([false, true])(
  'a bot run whose agent crashed ends with the fallback agent’s turn (Orca restarted since: %s)',
  async (restarted) => {
    const run = await botRun([SONNET])
    const exit = await crash(run)
    const before = run.watched()
    await exit()
    await eventually(() => expect(run.moves).toHaveLength(1))
    let { watch, ended } = before
    if (restarted) {
      await rig!.settleAccepted(run.moves[0]!, 'moved')
      before.ended.catch(() => {})
      before.watch.dispose()
      await rig!.crashRestartHostFromDisk()
      ;({ watch, ended } = run.watched())
    }
    await finishMovedTurn(run.moves[0]!)
    await expect(ended).resolves.toMatchObject({ outcome: 'success' })
    watch.dispose()
  }
)

it('a bot run whose agent crashed in a background wake turn ends with the fallback agent’s turn', async () => {
  const run = await botRun([SONNET])
  const { journal, userItemId, fence } = run
  const append = (name: string, body: Parameters<typeof journal.appendItem>[1]) =>
    journal.appendItem({ provider: 'orca', clientMessageId: name }, body, {
      fence: fence(),
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    })
  const wake = {
    kind: 'turn' as const,
    turnId: 'wake-turn',
    providerTurnId: 'wake-turn',
    state: 'running' as const,
    startedAt: NOW,
    originTurnItemId: 'orca:run-turn'
  }
  await append('run-turn', {
    kind: 'turn',
    turnId: 'run-turn',
    state: 'completed',
    outcome: 'success',
    startedAt: NOW,
    completedAt: NOW,
    userItemId
  })
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'started' },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Started the build.' }] },
    { fence: fence(), turnScope: { kind: 'turn', turnItemId: 'orca:run-turn' } }
  )
  await append('wake-turn', wake)
  const exit = agentExit(run)
  const { watch, ended } = run.watched(true)
  await exit()
  await eventually(() => expect(run.moves).toHaveLength(1))
  await finishMovedTurn(run.moves[0]!)
  // Not the first turn's words, which only said that the work started.
  await expect(ended).resolves.toMatchObject({ outcome: 'success', message: '' })
  watch.dispose()
})

it('a bot run whose agent crashed with no fallback agent left fails at once', async () => {
  const run = await botRun([])
  const exit = await crash(run)
  const { watch, ended } = run.watched()
  await exit()
  await expect(ended).resolves.toMatchObject({ outcome: 'failure', interrupted: true })
  expect(run.moves).toEqual([])
  watch.dispose()
})

it.each([
  ['goes on with the fallback agent after Orca stopped it', 'watchdog', 'success'],
  ['ends cancelled when a person stopped it first', 'person', 'cancellation'],
  ['ends cancelled when a person stopped a working one', 'person, no hang', 'cancellation']
] as const)('a bot run whose turn hung %s', async (_name, stopper, outcome) => {
  const { host, journal, moves, userItemId, fence, watched } = await botRun([SONNET])
  await appendRunningTurn(journal, { fence: fence(), name: 'run-turn', userItemId })
  let limit = (): void => {}
  const setTimer = globalThis.setTimeout
  const holdStall = (run: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms === BOT_CHAT_STALL_MS) {
      limit = run
    }
    return setTimer(run, ms, ...rest)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: holdStall forwards to the real setTimeout and returns its handle.
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(holdStall as typeof setTimeout)
  const start = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
  const running = (await journal.reads.item('orca:run-turn'))!
  const hung = createBotHungTurns({
    host: () => host,
    isBotChat: () => true,
    journal: {
      observe: (_id, onItems, onSeed) => {
        queueMicrotask(() => {
          onItems([running])
          onSeed('ready')
        })
        return () => {}
      }
    }
  })
  hung.statusChanged(SESSION, 'working')
  await Promise.resolve()
  clock.mockReturnValue(start + BOT_CHAT_STALL_MS)
  const { watch, ended } = watched()
  const stops = vi.spyOn(host.mutations, 'cancel')
  const moveOf = vi.spyOn(host.usageLimitContinue.fallback, 'moveOf')
  if (stopper !== 'watchdog') {
    await rig!.stop()
  }
  if (stopper !== 'person, no hang') {
    limit()
    await eventually(() => expect(stops.mock.calls.at(-1)?.[0].callerKey).toBe('bot-chat-stall'))
    await stops.mock.results.at(-1)!.value
  }
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'run-turn' },
    {
      kind: 'turn',
      turnId: 'run-turn',
      providerTurnId: 'run-turn',
      state: 'completed',
      outcome: 'cancellation',
      startedAt: NOW,
      completedAt: NOW,
      userItemId
    },
    { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  if (outcome === 'success') {
    // The run reads its turn's end before the move is decided.
    await Promise.race([ended, eventually(() => expect(moveOf).toHaveBeenCalled())])
  }
  hung.turnEnded(SESSION, 'run-turn')
  if (outcome === 'success') {
    await eventually(() => expect(moves).toHaveLength(1))
    await finishMovedTurn(moves[0]!)
  }
  await expect(ended).resolves.toMatchObject({ outcome })
  expect(moves).toHaveLength(outcome === 'success' ? 1 : 0)
  hung.dispose()
  watch.dispose()
})
