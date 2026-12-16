import { afterEach, expect, it } from 'vitest'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import { QUEUED_MESSAGE_PAUSED_SEND_FAILED } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

const automationRun = {
  origin: 'automation-run' as const,
  automationRun: {
    runId: 'run-1',
    automation: {
      id: 'auto-1',
      name: 'Watch PR',
      enabled: true,
      nextRunAt: 0,
      updatedAt: 0,
      dtstart: 0,
      rrule: '',
      workspaceId: null
    },
    trigger: 'manual' as const,
    instructionsLength: 3
  }
}

it('sends a held automation run after the running turn, never into it, ahead of later follow-ups', async () => {
  const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
  rig = current
  const running = await current.workingSend()
  // A run that failed to send, held behind the turn as the bot host writes it.
  const run = 'automation-run-card'
  await current.journal().queuedMessages.insert({
    messageId: run,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'run' }],
      ...automationRun
    },
    holdReason: QUEUED_MESSAGE_PAUSED_SEND_FAILED,
    // Marked to steer by an older build: Send still keeps it out of the running turn.
    deliveryMode: 'steer'
  })
  const sent = await current.send('typed follow-up', 'queue-if-active').result
  if (!sent.ok || !('queued' in sent.value)) {
    throw new Error('expected the follow-up to queue')
  }
  const typed = sent.value.queued.messageId
  const before = current.dispatch.mock.calls.length

  expect(await current.sendNow(run)).toMatchObject({
    ok: true,
    value: { queued: { messageId: run } }
  })
  expect(await current.journal().queuedMessages.get(run)).toMatchObject({
    state: 'waiting',
    deliveryMode: 'queue',
    holdReason: null
  })
  expect(current.dispatch.mock.calls).toHaveLength(before)

  await current.settleAccepted(running, 'running')
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  const runSubmission = await current.handoffId(run)
  expect(current.dispatch.mock.calls[before]![0].clientMessageId).toBe(runSubmission)
  await current.settleAccepted(runSubmission, 'run')
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 2))
  expect(current.dispatch.mock.calls[before + 1]![0].clientMessageId).toBe(
    await current.handoffId(typed)
  )
})

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_b', dispatchId: null, messages: [] }
}

// A failed turn holds its own agent's work; a lone run picked for another agent passes it, as the drain does.
it.each([
  [undefined, true],
  [{ agent: 'claude' }, false]
])(
  "a failed turn's pause refuses Resume for a held run on its own agent only (pick %o)",
  async (targetSelection, refused) => {
    const current = await createQueuedMessageTestRig({
      hostDeps: { isProviderSwitchReleased: () => true }
    })
    rig = current
    const working = await current.workingSend()
    await current.settleAccepted(working, 'working')
    const turn = (state: 'running' | 'completed') =>
      current.journal().appendItem(
        { provider: 'codex', threadId: THREAD, turnId: `turn-of-${working}`, ordinal: 0 },
        {
          kind: 'turn',
          turnId: `turn-of-${working}`,
          startedAt: HOST_TEST_NOW,
          userItemId: agentJournalSubmissionKey(working),
          ...(state === 'running'
            ? { state }
            : { state, completedAt: HOST_TEST_NOW, outcome: 'failure' as const })
        },
        { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    await turn('running')
    const run = 'automation-run-card'
    await current.journal().queuedMessages.insert({
      messageId: run,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'run' }],
        ...automationRun
      },
      deliveryMode: 'queue',
      holdReason: QUEUED_MESSAGE_PAUSED_SEND_FAILED,
      ...(targetSelection ? { targetSelection } : {})
    })
    // The failed turn pauses the queue; another agent's mail still runs as the next turn.
    await turn('completed')
    const mail = current.send('update the install docs', 'queue-if-active', {
      internal: true,
      from: MAIL
    })
    expect(await mail.result).toMatchObject({ ok: true })
    await eventually(async () =>
      expect((await current.submission(mail.id))?.handedOverAt).toBeDefined()
    )

    expect(await current.sendNow(run)).toMatchObject(
      refused
        ? {
            ok: false,
            refusal: {
              message: 'The queue is paused. Resume it after this turn to run this message.'
            }
          }
        : { ok: true, value: { queued: { messageId: run } } }
    )
    expect(await current.handoff(run)).toBeUndefined()
    // Released either way: refused, it waits on the pause itself, so the queue's Resume covers it.
    expect(await current.journal().queuedMessages.get(run)).toMatchObject({ holdReason: null })
  }
)

// Same agent, and a run picked for another agent: both check the pause on the released card.
it.each([undefined, { agent: 'claude' }])(
  'refuses Resume for a held run a restart pause skipped while it was held (pick %o)',
  async (targetSelection) => {
    const current = await createQueuedMessageTestRig({
      restartable: true,
      hostDeps: { isProviderSwitchReleased: () => true }
    })
    rig = current
    const working = await current.workingSend()
    await current.settleAccepted(working, 'working')
    const run = 'automation-run-card'
    await current.journal().queuedMessages.insert({
      messageId: run,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'run' }],
        ...automationRun
      },
      deliveryMode: 'queue',
      holdReason: QUEUED_MESSAGE_PAUSED_SEND_FAILED,
      ...(targetSelection ? { targetSelection } : {})
    })
    await current.restartHostProcess()
    // Another agent's mail runs past the restart pause, so the agent is working again.
    const mail = current.send('update the install docs', 'queue-if-active', {
      internal: true,
      from: MAIL
    })
    expect(await mail.result).toMatchObject({ ok: true })
    await eventually(async () => {
      if (current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
        current.proveOpen()
      }
      expect(current.dispatch.mock.calls.some(([call]) => call.clientMessageId === mail.id)).toBe(
        true
      )
    })

    expect(await current.sendNow(run)).toMatchObject({
      ok: false,
      refusal: { message: 'The queue is paused. Resume it after this turn to run this message.' }
    })
    expect(await current.handoff(run)).toBeUndefined()
  }
)
