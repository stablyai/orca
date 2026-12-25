import { afterEach, expect, it } from 'vitest'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { agentSessionMessagePayload } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionJournal } from '../../../agent-session-journal/store/journal-store'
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
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

const RESET = NOW + 60_000
let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

/** A background task's notification wakes the agent after the limit: it opens a turn no send
 *  started, journals the task's own notice in it and ends at once, with no agent output. */
async function appendWakeTurn(
  journal: AgentSessionJournal,
  fence: number,
  rows: { role: 'system' | 'assistant'; text: string }[]
): Promise<void> {
  const identity = { provider: 'orca' as const, clientMessageId: 'task-wake' }
  const itemId = agentJournalItemKey(identity)
  await journal.appendItem(
    identity,
    {
      kind: 'turn',
      turnId: 'task-wake',
      providerTurnId: 'task-wake',
      state: 'completed',
      outcome: 'success',
      startedAt: NOW + 1_000,
      completedAt: NOW + 1_014,
      userItemId: itemId
    },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  for (const [index, row] of rows.entries()) {
    await journal.appendItem(
      { provider: 'orca', clientMessageId: `task-wake-row-${index}` },
      { kind: 'message', role: row.role, blocks: [{ type: 'text', text: row.text }] },
      { fence, turnScope: { kind: 'turn', turnItemId: itemId } }
    )
  }
}

async function limitedChatThenWake(rows: Parameters<typeof appendWakeTurn>[2]) {
  let clock = NOW
  let account = 'account-a'
  rig = await createQueuedMessageTestRig({
    now: () => clock,
    agent: 'claude',
    restartable: true,
    accountKey: () => account,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    }
  })
  const current = rig
  const { host, store } = current
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await store.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  const fence = store.getRecord(SESSION)!.lease.runtimeFence
  await appendUsageLimitedTurn(journal, { fence, resetsAt: RESET })
  const cut = (await journal.reads.usageLimitCut())!
  await appendWakeTurn(journal, fence, rows)
  clock = RESET + 20_000
  return {
    host,
    journal,
    cut,
    child: () => host.collaboratorsForTests().sessions.get(SESSION)?.child,
    switchAccount: () => {
      account = 'account-b'
    },
    childUsageLimited: async () => (await journal.reads.outgrownChild({ fence })).usageLimited,
    continuations: async () =>
      (await journal.reads.pendingSubmissions()).map(({ origin }) => origin),
    clickContinue: () => {
      const body = hostTestMessage(NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE)
      const fields = {
        body: agentSessionMessagePayload(body),
        usageLimitContinuationOfTurnItemId: cut.turnItemId
      }
      return host.send(QUEUED_RIG_CALLER, {
        envelope: current.envelope(fields, 'agentSession.send', hostTestOperationId()),
        ...fields,
        body,
        userSend: true
      })
    }
  }
}

it('keeps a usage-limit cut through a background-task wake turn the agent did no work in', async () => {
  const { host, journal, cut, childUsageLimited, continuations } = await limitedChatThenWake([
    { role: 'system', text: 'Background shell command finished' }
  ])
  expect(await journal.reads.usageLimitCut()).toMatchObject({ turnItemId: cut.turnItemId })
  expect(await journal.reads.usageLimitSweepCut()).toMatchObject({ turnItemId: cut.turnItemId })
  expect(await childUsageLimited()).toBe(true)
  expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({
    turnItemId: cut.turnItemId,
    state: 'scheduled'
  })
  await host.usageLimitContinue.tick()
  expect(await continuations()).toEqual(['host'])
})

it("admits the person's Continue of a cut a no-work wake turn followed", async () => {
  const { clickContinue, continuations } = await limitedChatThenWake([
    { role: 'system', text: 'Background shell command finished' }
  ])
  expect(await clickContinue()).toMatchObject({ ok: true })
  expect(await continuations()).toEqual(['client'])
})

it('lets a wake turn the agent answered in supersede the cut', async () => {
  const { host, journal, childUsageLimited } = await limitedChatThenWake([
    { role: 'system', text: 'Background shell command finished' },
    { role: 'assistant', text: 'The build passed.' }
  ])
  expect(await journal.reads.usageLimitCut()).toBeNull()
  expect(await journal.reads.usageLimitSweepCut()).toBeNull()
  expect(await childUsageLimited()).toBe(false)
  expect(await host.readUsageLimitContinue(SESSION)).toBeUndefined()
})

it.each(['host continuation', "person's Continue"])(
  'replaces the spent child a no-work wake turn followed, despite its open subagent, on a %s',
  async (via) => {
    const { host, child, switchAccount, clickContinue } = await limitedChatThenWake([
      { role: 'system', text: 'Background shell command finished' }
    ])
    host.publishChildWorkEvidence(SESSION, [
      {
        type: 'live',
        observedAt: NOW,
        child: {
          handle: { idKind: 'task_id', id: 'sub-1' },
          kind: 'agent',
          residency: 'background',
          state: 'working',
          stoppable: true
        }
      }
    ])
    switchAccount()
    expect(child()?.accountKey).toBe('account-a')
    await (via === 'host continuation' ? host.usageLimitContinue.tick() : clickContinue())
    await eventually(() => expect(child()?.accountKey).toBe('account-b'))
  }
)
