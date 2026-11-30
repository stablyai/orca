import { afterEach, expect, it } from 'vitest'
import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import { agentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '../../shared/bot-types'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { BotRunChatCloser } from './bot-run-chat-close'
import { runChatQueueAtRest } from './bot-run-chat-queued-hold'

// A finished run chat stopped at a usage limit, with auto-continue off, gets another agent's mail:
// the card waits in its queue. Past its window the chat must stay open until the card is cleared.

const HOUR = 60 * 60 * 1000
let rig: QueuedMessageTestRig

afterEach(() => rig.dispose())

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_b', dispatchId: null, messages: [] }
}

function journal() {
  return rig.host.collaboratorsForTests().sessions.get(SESSION)!.journal
}

async function failAtUsageLimit(): Promise<void> {
  const key = { provider: 'orca' as const, clientMessageId: 'turn-limited' }
  await journal().appendItem(
    key,
    {
      kind: 'turn',
      turnId: 'limited',
      providerTurnId: 'limited',
      state: 'completed',
      outcome: 'failure',
      startedAt: HOST_TEST_NOW,
      completedAt: HOST_TEST_NOW
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await journal().appendItem(
    { provider: 'orca', clientMessageId: 'limited-limit' },
    {
      kind: 'status',
      ...agentSessionFailureWords(
        agentSessionFailureFact('usageLimitReached', {
          usageLimit: { resetsAt: HOST_TEST_NOW + 60_000 }
        }),
        { surface: 'row' }
      )
    },
    { fence: 1, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(key) } }
  )
}

async function mail(): Promise<string> {
  const result = await rig.send('update the install docs', 'queue-if-active', {
    internal: true,
    from: MAIL
  }).result
  if (!result.ok || !('queued' in result.value)) {
    throw new Error(`expected the mail to wait, got ${JSON.stringify(result)}`)
  }
  return result.value.queued.messageId
}

it.each(['before parking', 'while saving the park'] as const)(
  'a card queued behind a usage limit wakes the closer when withdrawn %s',
  async (withdrawal) => {
    rig = await createQueuedMessageTestRig()
    await failAtUsageLimit()
    const card = await mail()
    let now = 0
    let file = ''
    let releasePark!: () => void
    let parkStarted!: () => void
    const parkedAt = new Promise<void>((resolve) => {
      parkStarted = resolve
    })
    const parkWrite = new Promise<void>((resolve) => {
      releasePark = resolve
    })
    const closed: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the closer reads only the bot's id.
    const bot = { id: 'bot-1' } as Bot
    const closer = new BotRunChatCloser({
      path: () => 'list.jsonl',
      read: async () => file,
      append: async (_path, text) => {
        if (withdrawal === 'while saving the park' && text.includes('"parked":true')) {
          parkStarted()
          await parkWrite
        }
        file += text
      },
      write: async (_path, text) => {
        file = text
      },
      now: () => now,
      bots: () => [bot],
      hostDefault: () => '24h',
      ready: async () => {},
      chat: () => ({ lastActivityAt: 0, kept: false, inUse: false }),
      wasRunChat: () => true,
      automationChats: () => new Set(),
      rootOf: (sessionId) => sessionId,
      busy: async (_bot, sessionId) => {
        const quiet = await runChatQueueAtRest(rig.host, sessionId)
        if (!quiet && withdrawal === 'before parking') {
          parkStarted()
          await parkWrite
        }
        return quiet ?? 'busy'
      },
      owesReply: () => false,
      close: async (sessionId, admit, beforeRetire) => {
        const admission = { accepted: false }
        await rig.host
          .close(sessionId, 'evict', (work) => {
            admission.accepted = work.state === 'idle' && admit()
            return admission.accepted
          })
          .catch((error: unknown) => {
            if (admission.accepted) {
              throw error
            }
          })
        const retire = admission.accepted && (await beforeRetire())
        if (!retire || !retire()) {
          return false
        }
        closed.push(sessionId)
        return true
      }
    })
    const stop = rig.host.reads.onQueueSettled((id) => closer.wake([id]))
    try {
      closer.arm(bot, SESSION)
      now = 25 * HOUR
      const due = closer.sweep()
      await Promise.race([parkedAt, due])
      expect(closed).toEqual([])

      // No viewer. A committed withdrawal while the parked entry is saving must still reach it.
      expect(await rig.deleteQueued(card)).toMatchObject({ ok: true, value: { deleted: true } })
      releasePark()
      await due
      await closer.sweep()
      expect(closer.nextSweepAt()).toBe(49 * HOUR)
      expect(closed).toEqual([])

      now = 49 * HOUR
      await closer.sweep()
      expect(closed).toEqual([SESSION])
    } finally {
      releasePark()
      stop()
      closer.clear()
    }
  }
)

it('refuses an ordered close if a card arrives after the queue read', async () => {
  rig = await createQueuedMessageTestRig()
  await failAtUsageLimit()
  const atRest = await runChatQueueAtRest(rig.host, SESSION)
  expect(atRest?.()).toBe(true)
  await mail()
  let checked = false
  await expect(
    rig.host.close(SESSION, 'evict', (work) => {
      checked = true
      expect(work.state).toBe('idle')
      return atRest?.() === true
    })
  ).rejects.toThrow('kept this chat open')
  expect(checked).toBe(true)
  expect(await journal().queuedMessages.hasUnsettled()).toBe(true)
})
