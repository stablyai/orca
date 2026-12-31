import { afterEach, expect, it } from 'vitest'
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
import { appendUsageLimitedTurn } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import type { UsageLimitFallbackEntry } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-fallback-types'
import { markChatClosingOnItsOwnTurn } from './runs/bot-run-chat-own-close'
import { watchBotTurnEnds } from './runs/bot-run-turn-watch'

const RESET = NOW + 6 * 60 * 60_000

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

/** A chat on claude opus whose run turn hit its usage limit, with fallback entries `entries`. */
async function limitedRun(entries: readonly UsageLimitFallbackEntry[], autoContinue = true) {
  const moves: string[] = []
  const fallback: StructuredAgentSessionHostDeps['usageLimitProviderFallback'] = {
    candidates: () => [...entries],
    begin: (_id, _to, clientMessageId) => moves.push(clientMessageId),
    abort: () => {}
  }
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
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
  await appendUsageLimitedTurn(journal, {
    fence: store.getRecord(SESSION)!.lease.runtimeFence,
    resetsAt: RESET,
    userItemId: (await journal.reads.submission(id))!.providerItemId!
  })
  const watch = watchBotTurnEnds(host, { followsLimit: host, fallbackWait: { recheckMs: 20 } })
  const ended = watch.next({ sessionId: SESSION, clientMessageId: id, fingerprint: '' })
  return { host, store, journal, watch, ended, moves }
}

it.each([
  ['ends with the fallback agent’s turn', false],
  ['succeeds when the fallback agent’s turn closes its own chat', true]
])('a bot run whose turn hit its usage limit %s', async (_name, closesChat) => {
  const { host, store, journal, watch, ended, moves } = await limitedRun([
    { agent: 'claude', model: 'sonnet' }
  ])
  await host.usageLimitContinue.tick()
  await eventually(() => expect(moves).toHaveLength(1))
  const [move] = moves
  await rig!.settleAccepted(move!, 'moved')
  if (closesChat) {
    markChatClosingOnItsOwnTurn(SESSION)
  }
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'moved-turn' },
    {
      kind: 'turn',
      turnId: 'moved-turn',
      userItemId: agentJournalSubmissionKey(move!),
      ...(closesChat
        ? { state: 'interrupted' as const }
        : { state: 'completed' as const, outcome: 'success' as const }),
      startedAt: NOW,
      completedAt: NOW
    },
    { fence: store.getRecord(SESSION)!.lease.runtimeFence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await expect(ended).resolves.toMatchObject({ outcome: 'success' })
  watch.dispose()
})

it('a bot run with no fallback agent and no automatic continue ends on its usage limit', async () => {
  const { watch, ended } = await limitedRun([], false)
  await expect(ended).resolves.toMatchObject({ outcome: 'failure' })
  watch.dispose()
})
