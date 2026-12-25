// A turn Pi or OpenCode opens by itself: its answer reaches the chat app only when that conversation
// is all this Orca chat was ever asked by. Real journal, timeline and turn-end code.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { JsonlRpcTimelineLane } from '../jsonl-rpc/timeline-lane'
import { journalContextEpoch } from '../native-chat/agent-session-journal/context-epochs/journal-context-epoch'
import { applyJournalDomainDispatch } from '../native-chat/agent-session-journal/journal-domain-dispatch'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { readJournalSqlPoint } from '../native-chat/agent-session-journal/journal-sql-point-read'
import { journalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'
import {
  openStopJournal,
  target
} from '../native-chat/agent-session-journal/journal-stop-writer.test-fixture'
import { connectorPostAttempts } from './connector-post-attempts'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { endedTurn } from './external-conversation-ended-turn'
import type { ExternalConversationLinkStore } from './external-conversation-links'
import { handleUnwatchedLocalTurnEnd } from './local-turn-reply-queue'

const NOW = 1_700_000_000_000
const paneKey = chatPaneKey(target.sessionId)
const topic = (id: number) => ({
  source: 'telegram' as const,
  externalId: `telegram:100001001:-500001:topic:${id}`
})
const TOPIC = topic(7)

type Asked = Omit<AgentJournalMessageItem, 'kind' | 'role' | 'blocks'>
const from = (conversation: typeof TOPIC, deliveryId: string): Asked => ({
  origin: 'connector',
  connectorConversation: conversation,
  connectorDelivery: { account: 'telegram:100001001', conversation, deliveryId }
})
const TYPED_IN_ORCA: Asked = { typedBy: { by: 'host' } }

/** Mail a chat wakes to; `ownWork`: from a worker this conversation's own request started. */
const mail = (ownWork: boolean): Asked => ({
  from: {
    kind: 'agent',
    senders: [
      {
        party: { address: 'example', terminalHandle: null, orcaSessionId: null },
        name: 'Example agent',
        ...(ownWork ? { relation: 'worker' as const, toConversation: true as const } : {})
      }
    ],
    orchestration: {
      message: 'mail-notice',
      mailbox: 'run:example',
      dispatchId: null,
      messages: []
    }
  }
})

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((clean) => clean()))

function openChat(agent: string, options: { conversation?: typeof TOPIC; home?: true } = {}) {
  const fixture = openStopJournal({ transitions: true })
  const { db } = fixture
  const dir = mkdtempSync(join(tmpdir(), 'only-asker-'))
  let at = NOW
  let serial = 0
  const lane = new JsonlRpcTimelineLane({
    sink: { tryAppendTransition: fixture.sink.tryAppendTransition! },
    sessionId: target.sessionId,
    agent,
    generation: 'one',
    namespace: target.sessionId,
    pauseReading: () => {},
    resumeReading: () => {},
    onFailed: (reason) => {
      throw new Error(reason)
    },
    onInputAccepted: (clientMessageId) => {
      db.exec('BEGIN IMMEDIATE')
      applyJournalDomainDispatch(
        db,
        target,
        {
          kind: 'dispatch',
          input: { clientMessageId, state: 'accepted', fence: 1, providerIdentity: null }
        },
        at
      )
      db.exec('COMMIT')
    }
  })
  cleanups.push(() => {
    lane.dispose()
    fixture.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const link: ExternalConversationLink = {
    ...(options.conversation ?? TOPIC),
    paneKey,
    sessionId: target.sessionId,
    agent: 'pi',
    bot: { kind: options.home ? 'bot-chat' : 'bot', botId: 'example' },
    createdAt: NOW - 1000
  }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [{ id: 'workspace', externalConversations: [link] }]
  }
  const reads = journalSqlReads(
    { point: async (request) => readJournalSqlPoint(db, request) },
    target.sessionId
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: endedTurn only calls journalReads.
  const chat = { journalReads: async () => reads } as unknown as ConversationChat

  const admit = (clientMessageId: string, asked: Asked) => {
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Run the build' }],
      ...asked
    }
    db.exec('BEGIN IMMEDIATE')
    applyJournalDomainSubmission(
      db,
      dir,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId,
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint(target.sessionId, body),
          fence: 1,
          handoverRecorded: true,
          origin: 'client',
          source: { kind: 'user' }
        }
      },
      {
        identity: {
          sessionId: target.sessionId,
          workspaceId: 'workspace',
          hostId: 'local',
          agent: 'pi',
          providerHandle: null
        }
      },
      at
    )
    db.exec('COMMIT')
  }

  /** Runs one turn; `asked` opened it, or the agent did. Returns what its end posts. */
  const turn = async (text: string, asked?: Asked, endedAt?: number): Promise<string[]> => {
    const id = `turn-${(serial += 1)}`
    const endAt = endedAt ?? (at += 1000) + 500
    if (asked) {
      admit(id, asked)
    }
    lane.apply([
      { type: 'turn.open', turn: id, at },
      ...(asked ? [{ type: 'input.accepted' as const, clientMessageId: id, requestedAt: at }] : []),
      { type: 'text.delta', item: { id: `${id}-text` }, channel: 'assistant', text }
    ])
    const turnId = lane.openTurnId!
    lane.apply([
      { type: 'text.close', item: { id: `${id}-text` } },
      { type: 'turn.end', turn: id, at: endAt, state: 'completed', outcome: 'success' }
    ])
    const sequence = Number(
      db.prepare('SELECT last_sequence FROM journal_chat_state').get()?.last_sequence
    )
    const posted: string[] = []
    let read: ReturnType<typeof endedTurn> | undefined
    handleUnwatchedLocalTurnEnd({
      store,
      news: {
        kind: 'turn-ended',
        sessionId: target.sessionId,
        outcome: 'success',
        at: endAt,
        readTurn: () => {
          read = endedTurn(chat, target.sessionId, turnId, { epoch: target.epoch, sequence })
          return read
        }
      },
      origin: 'local',
      signal: new AbortController().signal,
      enqueueLocalTurnReply: (event) => {
        posted.push(
          `${event.conversation.externalId.split(':').at(-1)}: ${event.lastAssistantMessage}`
        )
        return true
      }
    })
    await read
    await new Promise((resolve) => setImmediate(resolve))
    return posted
  }
  return {
    db,
    reads,
    turn,
    wake: (text: string, endedAt?: number) => turn(text, undefined, endedAt)
  }
}

describe.each(['pi', 'opencode'])('a turn %s opens by itself', (agent) => {
  it('answers the one conversation that ever asked, however many people asked in it', async () => {
    const chat = openChat(agent)
    await chat.turn('Started.', from(TOPIC, 'maya-1'))
    expect(await chat.wake('Build done.')).toEqual(['7: Build done.'])
    await chat.turn('Started too.', from(TOPIC, 'ana-1'))
    expect(await chat.wake('Tests done.')).toEqual(['7: Tests done.'])
  })

  it.each<[string, Asked]>([
    ['a request typed in Orca', TYPED_IN_ORCA],
    [
      'compact instructions typed in Orca',
      { ...TYPED_IN_ORCA, command: { name: 'compact', instructions: 'Keep the private plan' } }
    ],
    [
      'a waiting message edited in Orca',
      { connectorDelivery: from(TOPIC, 'edited-1').connectorDelivery }
    ],
    ['a schedule', { origin: 'automation-run' }],
    ['mail from another agent', mail(false)],
    ['another topic', from(topic(8), 'other-1')]
  ])('stays in Orca from %s on, and when that came first', async (_name, other) => {
    const after = openChat(agent)
    await after.turn('Started.', from(TOPIC, 'maya-1'))
    expect(await after.wake('Build done.')).toEqual(['7: Build done.'])
    await after.turn('Other work started.', other)
    expect(await after.wake('Private result.')).toEqual([])

    const before = openChat(agent)
    await before.turn('Other work started.', other)
    await before.turn('Hello.', from(TOPIC, 'maya-1'))
    expect(await before.wake('Private result.')).toEqual([])
  })

  it('still answers after a report on that conversation’s own work', async () => {
    const chat = openChat(agent)
    await chat.turn('Started.', from(TOPIC, 'maya-1'))
    await chat.turn('Worker finished.', mail(true))
    expect(await chat.wake('Build done.')).toEqual(['7: Build done.'])
  })

  it('still answers after a compact that says nothing', async () => {
    const chat = openChat(agent)
    await chat.turn('Started.', from(TOPIC, 'maya-1'))
    await chat.turn('Compacted.', { ...TYPED_IN_ORCA, command: { name: 'compact' } })
    expect(await chat.wake('Build done.')).toEqual(['7: Build done.'])
  })

  it('names the asker after a rewind, but not for a turn from before it', async () => {
    const chat = openChat(agent)
    await chat.turn('Started.', from(TOPIC, 'maya-1'))
    const now = { epoch: target.epoch, sequence: Number.MAX_SAFE_INTEGER }
    expect(await chat.reads.onlyAsker(now)).toEqual(TOPIC)
    chat.db.exec('UPDATE journal_chat_state SET context_boundary=2')
    expect(await chat.reads.onlyAsker(now)).toBeNull()
    const rewound = { ...now, epoch: journalContextEpoch(target.epoch, 2) }
    expect(await chat.reads.onlyAsker(rewound)).toEqual(TOPIC)
  })

  it('keeps two topics apart', async () => {
    const seven = openChat(agent)
    const eight = openChat(agent, { conversation: topic(8) })
    await seven.turn('Started.', from(TOPIC, 'maya-1'))
    await eight.turn('Started.', from(topic(8), 'ana-1'))
    expect(await eight.wake('Tests done.')).toEqual(['8: Tests done.'])
    expect(await seven.wake('Build done.')).toEqual(['7: Build done.'])
  })

  it('posts once when the agent already replied there itself', async () => {
    const chat = openChat(agent)
    await chat.turn('Started.', from(TOPIC, 'maya-1'))
    expect(await chat.wake('Build done.')).toEqual(['7: Build done.'])
    cleanups.push(connectorPostAttempts.attempted(paneKey, 'reply-1', TOPIC.externalId))
    // The attempt is stamped by the real clock, so this turn runs from before it to long after.
    expect(await chat.wake('I posted the result.', 4_000_000_000_000)).toEqual([])
  })

  it('stays in Orca in the shared home chat', async () => {
    const own = openChat(agent)
    const home = openChat(agent, { home: true })
    for (const chat of [own, home]) {
      await chat.turn('Started.', from(TOPIC, 'maya-1'))
    }
    expect(await own.wake('Build done.')).toEqual(['7: Build done.'])
    expect(await home.wake('Build done.')).toEqual([])
  })
})

it.each(['antigravity', 'claude', 'codex', 'grok'])(
  'leaves an unnamed turn %s opens in Orca, as before',
  async (agent) => {
    const chat = openChat(agent)
    await chat.turn('Started.', from(TOPIC, 'maya-1'))
    expect(await chat.wake('Build done.')).toEqual([])
  }
)
