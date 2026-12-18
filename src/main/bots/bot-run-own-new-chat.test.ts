// A bot run whose own turn starts a new Home Chat (`orca bot new-chat`) is cut by that close. The
// chat host, its journal, the Home replacement and the run's turn watch are real; the bot record and
// its new Home's start are the test's.
import { afterEach, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import { makeTestBot } from './bot.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as HOME,
  HOST_TEST_THREAD,
  hostTestAttachParams,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { botChatSessions } from './bot-chat-session'
import { watchBotTurnEnds } from './bot-run-turn-watch'
import { withNativeChatCutTurnNotices } from '../../shared/native-chat/transcript/turns/native-chat-cut-turn-notice'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

/** The bot's Home runs the run's turn, which has said `said` so far. */
async function runningInHome(said: string) {
  rig = await createQueuedMessageTestRig()
  const current = rig
  let bot: Bot = makeTestBot({ id: 'bot-1', agent: 'codex', chatSessionId: HOME })
  const chats = botChatSessions({
    bots: {
      list: () => [bot],
      setHome: async (_id, _of, home) => (bot = { ...bot, chatSessionId: home.sessionId })
    },
    host: async () => current.host,
    createChat: async (_bot, sessionId) => {
      const attached = await current.host.attach(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(null, {
          envelope: {
            sessionId,
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          },
          providerHandle: { kind: 'codex', threadId: `thread-${sessionId}` }
        })
      )
      expect(attached).toMatchObject({ ok: true })
    },
    showTab: async () => {},
    // As closeReplacedBotChat closes it.
    closeChat: async (sessionId) => {
      await current.host.close(sessionId, 'evict')
      return { stopped: true }
    },
    dropUnreadMail: async () => {}
  })
  const watch = watchBotTurnEnds(current.host, { waitForBackgroundWork: true })
  const run = await current.workingSend()
  const fingerprint = (await current.submission(run))!.payloadFingerprint
  const turn = { provider: 'codex' as const, threadId: HOST_TEST_THREAD, turnId: 'turn-run' }
  await current.host.settleLateDispatch({
    sessionId: HOME,
    clientMessageId: run,
    providerIdentity: { ...turn, ordinal: 0 }
  })
  current.providerEvents().appendLifecycleBatch!(
    'turn-run-running',
    [
      {
        kind: 'item',
        identity: { ...turn, ordinal: 1 },
        body: {
          kind: 'turn',
          turnId: 'turn-run',
          userItemId: agentJournalSubmissionKey(run),
          state: 'running',
          startedAt: HOST_TEST_NOW
        },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    ],
    { lifecycle: true }
  )
  current.providerEvents().appendLifecycleBatch!(
    'turn-run-said',
    [
      {
        kind: 'item',
        identity: { ...turn, ordinal: 2 },
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: said }] },
        turnScope: {
          kind: 'turn',
          turnItemId: agentJournalItemKey({ ...turn, ordinal: 1 })
        }
      }
    ],
    { lifecycle: true }
  )
  const ended = watch.next({ sessionId: HOME, clientMessageId: run, fingerprint })
  /** The retired chat's status lines and the cut-turn notices its transcript derives. */
  const retired = async () => {
    const page = await current.host.history({ sessionId: HOME, direction: 'tail' })
    if (!page.ok) {
      throw new Error('history refused')
    }
    const { items } = page.page
    return {
      notices: withNativeChatCutTurnNotices(items).length - items.length,
      lines: items.flatMap((item) => (item.body.kind === 'status' ? [item.body.text] : []))
    }
  }
  return { chats, ended, home: () => bot.chatSessionId, retired }
}

it('a run that starts a new Home Chat from its own turn ends as it asked, with what it said', async () => {
  const { chats, ended, home, retired } = await runningInHome('Wrote today’s notes.')
  // `orca bot new-chat` from the Home itself: the caller is the chat it replaces.
  const next = await chats.reset('bot-1', 'owner', HOME)
  expect(home()).toBe(next)
  expect(await ended).toEqual({ outcome: 'success', message: 'Wrote today’s notes.' })
  // The retired chat reads as replaced, never as an agent that stopped mid-reply.
  expect(await retired()).toEqual({ notices: 0, lines: ['Continued in a new Home Chat.'] })
})

it('a run whose Home another caller replaces still has no result of its own', async () => {
  const { chats, ended, retired } = await runningInHome('Halfway there.')
  // The owner's New Home Chat, or a script: not the run's turn.
  await chats.reset('bot-1', 'owner')
  // Cut with no verdict: it ends interrupted, never completed with what it had said.
  expect(await ended).toEqual({ outcome: 'failure', message: '', interrupted: true })
  expect(await retired()).toEqual({ notices: 1, lines: [] })
})
