import { afterEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { agentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestMessage
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { readTestJournalItems } from '../native-chat/agent-session-journal/journal-observation.test-support'
import { botChatSessions } from './bot-chat-session'
import { botMemorySaveChatBot } from './bot-memory-save-watch'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'

// C4 MS-C1-07: between the watch's last check and the chat writer's admission (the lazy import, the
// bot's lock, the host), a newer turn can end, or the bot can stop saving in this chat. The save
// carries the turn that triggered it and the bot's eligibility; the writer and the bot's lock
// refuse it then, so nothing stale is ever written.

type Ended = 'success' | 'failed' | 'stopped' | 'usage-limit' | 'running'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

async function journalOf(current: QueuedMessageTestRig) {
  const journal = (await current.host.conversation(HOST_TEST_SESSION)).journal
  const fence = current.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
  return { journal, fence }
}

/** A turn as the chat's journal records it: opened by a person's message, then ended as `ended`. */
async function turn(current: QueuedMessageTestRig, turnId: string, ended: Ended) {
  const { journal, fence } = await journalOf(current)
  const opener = { provider: 'orca' as const, clientMessageId: `${turnId}-opener` }
  await journal.appendItem(opener, hostTestMessage(turnId), {
    fence,
    turnScope: AGENT_JOURNAL_THREAD_SCOPE
  })
  const row = { provider: 'orca' as const, clientMessageId: turnId }
  const body: AgentJournalItemBody = {
    kind: 'turn',
    turnId,
    providerTurnId: turnId,
    userItemId: agentJournalItemKey(opener),
    startedAt: 1,
    ...(ended === 'running'
      ? { state: 'running' as const }
      : {
          state: 'completed' as const,
          completedAt: 2,
          outcome:
            ended === 'success' ? 'success' : ended === 'stopped' ? 'cancellation' : 'failure'
        })
  }
  await journal.appendItem(row, body, { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE })
  if (ended === 'usage-limit') {
    await journal.appendItem(
      { provider: 'orca', clientMessageId: `${turnId}-limit` },
      {
        kind: 'status',
        ...agentSessionFailureWords(
          agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: 10 } }),
          { surface: 'row' }
        )
      },
      { fence, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(row) } }
    )
  }
}

/** The bot as its lock reads it, editable by the test; `linked`: its connector link to the chat. */
function setup(options: { home?: string } = {}) {
  const current = rig!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the send reads only these fields.
  let bot = {
    id: 'bot-1',
    agent: 'codex',
    chatSessionId: options.home ?? HOST_TEST_SESSION,
    folderWorkspaceId: 'home'
  } as Bot
  let linked = false
  let gate: Promise<void> | null = null
  const host: StructuredAgentSessionHost = Object.create(current.host)
  // The admission waits here, after the bot's lock and the host, before the writer.
  host.send = async (...args) => {
    await gate
    return current.host.send(...args)
  }
  const chats = botChatSessions({
    bots: { list: () => [bot], setChatSession: async () => bot },
    host: async () => host,
    createChat: async () => {},
    showTab: async () => {},
    closeChat: async () => ({ stopped: true }),
    dropUnreadMail: async () => {}
  })
  const save = (afterTurnId: string) =>
    chats.sendToSession('bot-1', HOST_TEST_SESSION, 'Save your memory.', undefined, {
      kind: 'memory-save',
      memorySave: { percent: 76 },
      afterTurnId,
      eligible: (loaded) =>
        botMemorySaveChatBot({
          bot: loaded,
          sessionId: HOST_TEST_SESSION,
          answersConnector: () => linked,
          ownChat: () => true
        }) === loaded.id
    })
  return {
    save,
    hold: () => {
      let release = (): void => {}
      gate = new Promise<void>((resolve) => (release = resolve))
      return release
    },
    setBot: (next: Partial<Bot>) => (bot = { ...bot, ...next }),
    link: (next: boolean) => (linked = next)
  }
}

/** A save the writer admits is written at once; its delivery to the agent settles later, so this
 *  waits on the journal rather than on that delivery. */
async function admitted(current: QueuedMessageTestRig, pending: Promise<unknown>) {
  pending.catch(() => {})
  await eventually(async () => expect(await saves(current)).toBe(1))
}

/** Memory saves the chat's journal holds: none is ever written for a refused one. */
async function saves(current: QueuedMessageTestRig): Promise<number> {
  const { journal } = await journalOf(current)
  return (await readTestJournalItems(journal)).filter(
    ({ body }) => body.kind === 'message' && body.origin === 'memory-save'
  ).length
}

describe('a memory save is admitted only for the turn end that triggered it', () => {
  it('admits a save right after its own successful turn (control)', async () => {
    rig = await createQueuedMessageTestRig()
    await turn(rig, 'trigger', 'success')
    await admitted(rig, setup().save('trigger'))
  })

  it.each<Ended>(['failed', 'stopped', 'usage-limit'])(
    'writes nothing when a newer %s turn ends while the save waits for admission',
    async (newer) => {
      rig = await createQueuedMessageTestRig()
      await turn(rig, 'trigger', 'success')
      const chat = setup()
      const release = chat.hold()
      const pending = chat.save('trigger')
      await turn(rig, 'newer', newer)
      release()
      expect((await pending).outcome.kind).toBe('refused')
      expect(await saves(rig)).toBe(0)
      expect(await rig.drafts()).toEqual([])
    }
  )

  it('refuses a save while a newer turn is still running, never parking it', async () => {
    rig = await createQueuedMessageTestRig()
    await turn(rig, 'trigger', 'success')
    await turn(rig, 'newer', 'running')
    expect((await setup().save('trigger')).outcome.kind).toBe('refused')
    expect(await rig.drafts()).toEqual([])
  })
})

describe('a memory save is admitted only while the bot still saves in that chat', () => {
  it('refuses once the Home chat was reset to a new chat', async () => {
    rig = await createQueuedMessageTestRig()
    await turn(rig, 'trigger', 'success')
    const chat = setup()
    chat.setBot({ chatSessionId: 'new-home' })
    expect((await chat.save('trigger')).outcome.kind).toBe('refused')
    expect(await saves(rig)).toBe(0)
  })

  it('refuses once the bot is paused', async () => {
    rig = await createQueuedMessageTestRig()
    await turn(rig, 'trigger', 'success')
    const chat = setup()
    chat.setBot({ paused: true })
    expect((await chat.save('trigger')).outcome.kind).toBe('refused')
    expect(await saves(rig)).toBe(0)
  })

  it('refuses once a connector chat is unlinked, and saves while it is linked (control)', async () => {
    rig = await createQueuedMessageTestRig()
    await turn(rig, 'trigger', 'success')
    const chat = setup({ home: 'home-elsewhere' })
    chat.link(false)
    expect((await chat.save('trigger')).outcome.kind).toBe('refused')
    expect(await saves(rig)).toBe(0)
    chat.link(true)
    await admitted(rig, chat.save('trigger'))
  })
})
