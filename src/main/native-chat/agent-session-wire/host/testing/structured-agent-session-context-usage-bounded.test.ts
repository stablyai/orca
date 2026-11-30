// The whole-journal context read stays bounded however long the chat is: the newest turn rows for
// usage, and a window a writer recorded far back (it writes one only when none is held) from its
// own index. A clear still hides everything before it.
import { afterEach, expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  CONTEXT_USAGE_TURN_ROWS,
  CONTEXT_WINDOW_FALLBACK_ROWS
} from '../../../agent-session-journal/journal-sql-context-usage-read'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION } from './structured-agent-session-host-test-data.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

const estimate = (inputTokens: number) => ({
  kind: 'estimate' as const,
  usage: { inputTokens, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, outputTokens: 0 },
  capturedAt: 1
})

function turn(
  index: number,
  contextUsage?: Extract<AgentJournalItemBody, { kind: 'turn' }>['contextUsage']
): AgentJournalItemBody {
  return {
    kind: 'turn',
    turnId: `t${index}`,
    providerTurnId: `t${index}`,
    state: 'completed',
    outcome: 'success',
    startedAt: index + 1,
    completedAt: index + 1,
    ...(contextUsage ? { contextUsage } : {})
  }
}

async function chat() {
  rig = await createQueuedMessageTestRig()
  const journal = (await rig.host.conversation(HOST_TEST_SESSION)).journal
  const fence = rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
  let index = 0
  const append = (body: AgentJournalItemBody) =>
    journal.appendItem(
      { provider: 'orca', clientMessageId: body.kind === 'turn' ? body.turnId : `row-${index}` },
      body,
      {
        fence,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    )
  return { journal, append, next: () => index++ }
}

it('finds a window recorded far past the bounded turn rows, with the newest usage', async () => {
  const { journal, append, next } = await chat()
  await append(turn(next(), { window: { tokens: 1_000_000, capturedAt: 1 }, used: estimate(10) }))
  for (let i = 0; i < CONTEXT_USAGE_TURN_ROWS * 2; i++) {
    await append(turn(next(), { used: estimate(1_000 + i) }))
  }
  expect(await journal.reads.contextUsage()).toEqual({
    window: { tokens: 1_000_000, capturedAt: 1 },
    used: estimate(1_000 + CONTEXT_USAGE_TURN_ROWS * 2 - 1)
  })
})

it('never reads a window or usage from before the newest clear', async () => {
  const { journal, append, next } = await chat()
  await append(
    turn(next(), { window: { tokens: 200_000, capturedAt: 1 }, used: estimate(150_000) })
  )
  await append({
    kind: 'status',
    text: 'Context cleared',
    presentation: 'context-cleared',
    contextClear: { operationId: 'clear-1', afterFence: 1, clearedAt: 2 }
  })
  await append(turn(next()))
  expect(await journal.reads.contextUsage()).toEqual({})
})

it('treats usage older than the bounded turn rows as unmeasured', async () => {
  const { journal, append, next } = await chat()
  await append(
    turn(next(), { window: { tokens: 200_000, capturedAt: 1 }, used: estimate(150_000) })
  )
  for (let i = 0; i < CONTEXT_USAGE_TURN_ROWS; i++) {
    await append(turn(next()))
  }
  // The window is still the chat's; the old usage is not restated by any recent turn.
  expect(await journal.reads.contextUsage()).toEqual({ window: { tokens: 200_000, capturedAt: 1 } })
})

it('takes the newest of many held windows once the recent turns stop restating one', async () => {
  const { journal, append, next } = await chat()
  for (let i = 0; i < CONTEXT_WINDOW_FALLBACK_ROWS * 2; i++) {
    await append(turn(next(), { window: { tokens: 200_000, capturedAt: 1 } }))
  }
  await append(turn(next(), { window: { tokens: 1_000_000, capturedAt: 2 } }))
  for (let i = 0; i < CONTEXT_USAGE_TURN_ROWS; i++) {
    await append(turn(next()))
  }
  expect(await journal.reads.contextUsage()).toEqual({
    window: { tokens: 1_000_000, capturedAt: 2 }
  })
})
