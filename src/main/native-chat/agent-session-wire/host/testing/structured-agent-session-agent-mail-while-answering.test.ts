import { afterEach, describe, expect, it } from 'vitest'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

// Codex drops the answer it is writing when a message steers its turn (stablyai/orca#75979).
let rig: QueuedMessageTestRig

afterEach(() => rig.dispose())

const mail = (urgent?: true): AgentMessageSource => {
  const messages = urgent ? [{ messageId: 'm1', runId: 'r1', from: 'term_a', urgent }] : []
  const notice = { message: 'mail-notice' as const, mailbox: 'term_b', dispatchId: null, messages }
  return { kind: 'agent', senders: [], orchestration: notice }
}

/** A running turn, with the live child writing its answer until the case says not. */
async function answering(options?: { agent: 'claude' }) {
  rig = await createQueuedMessageTestRig(options)
  const capture = rig.adapter.captureMessageSteeringInputs!
  const turn = {
    writing: true,
    reads: 0,
    wakeQueue: () => rig.providerEvents()!.publish({ queueOnly: true })
  }
  rig.adapter.captureMessageSteeringInputs = (input) => {
    turn.reads += 1
    const live = capture(input)
    return live.kind === 'codex' && turn.writing ? { ...live, writingAnswer: true } : live
  }
  const working = await rig.workingSend()
  await rig.settleAccepted(working, 'working')
  await rig.journal().appendItem(
    { provider: 'codex', threadId: THREAD, turnId: `turn-of-${working}`, ordinal: 0 },
    {
      kind: 'turn',
      turnId: `turn-of-${working}`,
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(working),
      state: 'running'
    },
    {
      fence: rig.store.requireWritableRecord(SESSION).lease.runtimeFence,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  )
  return turn
}

/** Another agent's reply; how many times the provider was handed its words is `handed`. */
async function reply(text: string, urgent?: true): Promise<void> {
  const from = mail(urgent)
  const sent = await rig.send(text, 'queue-if-active', { internal: true, from }).result
  expect(sent).toMatchObject({ ok: true })
}

const handed = (text: string) =>
  rig.dispatch.mock.calls.filter(([input]) => JSON.stringify(input.body).includes(text)).length

describe("another agent's mail while Codex writes its answer", () => {
  it("waits for the turn's next step, then goes in once", async () => {
    const turn = await answering()
    await reply('reply one')
    await reply('reply two')
    const { reads } = turn
    turn.wakeQueue()
    await eventually(() => expect(turn.reads).toBeGreaterThan(reads))
    expect((await rig.drafts()).map((card) => card.state)).toEqual(['waiting', 'waiting'])

    turn.writing = false
    turn.wakeQueue()
    await eventually(() => expect([handed('reply one'), handed('reply two')]).toEqual([1, 1]))
    expect(await rig.drafts()).toEqual([])
  })

  it("keeps waiting while a person's steer goes in at once", async () => {
    await answering()
    await reply('reply one')
    await rig.send('use the other file').result
    await eventually(() => expect(handed('use the other file')).toBe(1))
    expect(handed('reply one')).toBe(0)
  })

  it('lets a question past the waiting reply at once', async () => {
    await answering()
    await reply('reply one')
    await reply('which file?', true)
    await eventually(() => expect(handed('which file?')).toBe(1))
    expect(rig.host.reads.writingAnswer(SESSION)).toBe(true)
    expect(handed('reply one')).toBe(0)
  })

  it('still joins a running Claude turn at once', async () => {
    await answering({ agent: 'claude' })
    await reply('reply one')
    await eventually(() => expect(handed('reply one')).toBe(1))
  })
})
