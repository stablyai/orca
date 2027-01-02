import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionJournalIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import {
  agentJournalTurnBody,
  readAgentJournalTurn
} from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { readTestJournalItems } from '../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { createTrackedJournalOpener } from '../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { journalLifecycleItemMutation } from '../../native-chat/agent-session-journal/writing/journal-lifecycle-mutation'
import { createLegacyProviderTimelineIdentityScheme } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import { providerKey } from '../../native-chat/agent-session-timeline/provider-timeline-rows'
import {
  HISTORY_CATCH_UP_MAX_BYTES,
  continuedOutsideNotice,
  continuedOutsideRecordId
} from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { createDeferredStructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { testEventSinkLogging } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { ACP_HANDLE_TRANSPORT } from '../session/acp-structured-agent-definitions'
import { acpNamedTextKey } from '../timeline/acp-turn-messages'
import { catchUpAcpHistory } from './acp-history-catch-up'
import type { AcpLoadHistoryFrame } from './acp-history-replay'

const SESSION = 'session-acp-catch-up-batches'
const PROVIDER_SESSION = 'ses_opencode_batches'
const OPENCODE_DIALECT = acpLaunchSpecFor('opencode')!.dialect
const SOUL_UPDATE =
  "[Your SOUL.md was updated; this replaces your earlier standing instructions. They rank below the user's current request.]\n\n"
const ORCA_CONTEXT = '<orca_context>\nYour other chats: none.\n</orca_context>\n'
const journals = createTrackedJournalOpener({ legacyInputs: true })
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

function chunkFrame(kind: 'user' | 'agent', messageId: string, text: string): AcpLoadHistoryFrame {
  return {
    method: 'session/update',
    params: {
      sessionId: PROVIDER_SESSION,
      update: {
        sessionUpdate: `${kind}_message_chunk`,
        messageId,
        content: { type: 'text', text }
      }
    }
  }
}

async function openHarness(options?: { withDividerForTurn?: string }) {
  const root = await mkdtemp(join(tmpdir(), 'orca-acp-catch-up-batches-'))
  const journal = await journals.open({
    identity: {
      sessionId: SESSION,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'opencode',
      providerHandle: {
        transport: ACP_HANDLE_TRANSPORT,
        agent: 'opencode',
        nativeId: PROVIDER_SESSION
      }
    } satisfies AgentSessionJournalIdentity,
    stateDirectory: root,
    now: () => 1_700_000_000
  })
  const deferred = createDeferredStructuredAgentSessionEventSink(testEventSinkLogging())
  deferred.bind({ journal, fence: 1, publish: () => {} })
  cleanups.push(async () => {
    deferred.close()
    await journals.closeAll()
    await rm(root, { recursive: true, force: true })
  })

  const scheme = createLegacyProviderTimelineIdentityScheme({
    agent: 'opencode',
    sessionId: SESSION
  })
  const turnAddress = { namespace: PROVIDER_SESSION, key: providerKey('native-turn-1') }
  const nativeTurnIdentity = scheme.turn(turnAddress)
  const nativeTurnKey = agentJournalItemKey(nativeTurnIdentity)
  const nativeUserIdentity = { provider: 'orca' as const, clientMessageId: 'native-user-1' }
  const nativeUserKey = agentJournalItemKey(nativeUserIdentity)
  const initialReplyIdentity = scheme.item({
    namespace: PROVIDER_SESSION,
    family: 'item',
    thread: PROVIDER_SESSION,
    key: providerKey(acpNamedTextKey('msg_initial', 'assistant'))
  })
  const seedMutations = [
    journalLifecycleItemMutation(
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE },
      nativeTurnIdentity,
      agentJournalTurnBody({
        turnId: scheme.turnId(turnAddress),
        state: 'completed',
        userItemId: nativeUserKey
      })
    ),
    journalLifecycleItemMutation(
      { turnScope: { kind: 'turn', turnItemId: nativeTurnKey } },
      nativeUserIdentity,
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Initial prompt' }] }
    ),
    journalLifecycleItemMutation(
      { turnScope: { kind: 'turn', turnItemId: nativeTurnKey } },
      initialReplyIdentity,
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Initial reply' }] }
    ),
    ...(options?.withDividerForTurn
      ? [
          journalLifecycleItemMutation(
            { turnScope: AGENT_JOURNAL_THREAD_SCOPE },
            {
              provider: 'legacy',
              agent: 'opencode',
              sessionId: SESSION,
              recordId: continuedOutsideRecordId(options.withDividerForTurn)
            },
            continuedOutsideNotice(false)
          )
        ]
      : [])
  ]
  const admission = deferred.sink.appendLifecycleBatch?.('seed-native-turn', seedMutations)
  expect(admission).toEqual({ accepted: true })
  expect(await deferred.sink.written?.()).toEqual({ ok: true })

  const warnings: { message: string; details?: Record<string, unknown> }[] = []
  const logger = {
    warn: (message: string, details?: Record<string, unknown>) => {
      warnings.push({ message, details })
    },
    error: (message: string, details?: Record<string, unknown>) => {
      warnings.push({ message, details })
    }
  }
  return { journal, sink: deferred.sink, warnings, logger }
}

/** A chat-sent turn that ended on Orca's own note, or on the agent's reply `msg_reply_<id>`. */
function sentTurn(
  id: string,
  words: string,
  outcome: { note: string } | { reply: string },
  followup?: string
) {
  const scheme = createLegacyProviderTimelineIdentityScheme({
    agent: 'opencode',
    sessionId: SESSION
  })
  const address = { namespace: PROVIDER_SESSION, key: providerKey(id) }
  const turn = scheme.turn(address)
  const turnScope = { kind: 'turn' as const, turnItemId: agentJournalItemKey(turn) }
  const user = { provider: 'orca' as const, clientMessageId: id }
  const sent = (text: string): AgentJournalItemBody => ({
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }]
  })
  return [
    journalLifecycleItemMutation(
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE },
      turn,
      agentJournalTurnBody({
        turnId: scheme.turnId(address),
        state: 'completed',
        userItemId: agentJournalItemKey(user)
      })
    ),
    journalLifecycleItemMutation({ turnScope }, user, sent(words)),
    ...(followup
      ? [
          journalLifecycleItemMutation(
            { turnScope },
            { provider: 'orca', clientMessageId: `followup:${id}` },
            sent(followup)
          )
        ]
      : []),
    'note' in outcome
      ? journalLifecycleItemMutation(
          { turnScope },
          { provider: 'orca', clientMessageId: `note:${id}` },
          { kind: 'status', text: outcome.note, tone: 'error' }
        )
      : journalLifecycleItemMutation(
          { turnScope },
          scheme.item({
            namespace: PROVIDER_SESSION,
            family: 'item',
            thread: PROVIDER_SESSION,
            key: providerKey(acpNamedTextKey(`msg_reply_${id}`, 'assistant'))
          }),
          { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: outcome.reply }] }
        )
  ]
}

function messageTexts(items: readonly AgentJournalRenderItem[]): string[] {
  return items.flatMap((item) =>
    item.body.kind === 'message'
      ? item.body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
      : []
  )
}

describe('ACP history catch-up batch splitting', () => {
  it('adds only the outside messages when a replay returns prompts the agent never answered', async () => {
    const { journal, sink, warnings, logger } = await openHarness()
    sink.appendLifecycleBatch?.('seed-unanswered-turns', [
      ...sentTurn('failed', 'Fix @README.md', { note: 'Insufficient credits.' }),
      ...sentTurn(
        'stopped',
        'List the open TODOs',
        { note: 'Cancellation requested.' },
        'Start with the cart'
      ),
      ...sentTurn('answered', 'Fix the login', { reply: 'Login fixed' }, 'Keep going')
    ])
    expect(await sink.written?.()).toEqual({ ok: true })

    await catchUpAcpHistory({
      sessionId: SESSION,
      agent: 'opencode',
      providerSessionId: PROVIDER_SESSION,
      dialect: OPENCODE_DIALECT,
      identity: 'user-message-id',
      frames: [
        chunkFrame('user', 'msg_u1', 'Initial prompt'),
        chunkFrame('agent', 'msg_initial', 'Initial reply'),
        chunkFrame('user', 'msg_failed', 'Fix @README.md'),
        {
          method: 'session/update',
          params: {
            sessionId: PROVIDER_SESSION,
            update: {
              sessionUpdate: 'user_message_chunk',
              messageId: 'msg_failed',
              content: { type: 'resource_link', uri: 'file:///repo/README.md', name: 'README.md' }
            }
          }
        },
        chunkFrame('user', 'msg_outside', `${ORCA_CONTEXT}Ask me first.\nList the open TODOs`),
        chunkFrame('user', 'msg_pasted', `${SOUL_UPDATE}Ask me first.\nList the open TODOs`),
        chunkFrame('user', 'msg_stopped', `${ORCA_CONTEXT}List the open TODOs`),
        chunkFrame('user', 'msg_followup', 'Start with the cart'),
        chunkFrame('user', 'msg_answered', 'Fix the login'),
        chunkFrame('user', 'msg_steered', 'Keep going'),
        chunkFrame('agent', 'msg_reply_answered', 'Login fixed'),
        chunkFrame('user', 'msg_outside_again', 'Keep going')
      ],
      sink,
      assertCurrent: () => {},
      logger
    })

    expect(warnings).toEqual([])
    const texts = messageTexts(await readTestJournalItems(journal))
    // Left out: an opener answered only after a follow-up can't be told from one sent outside Orca.
    expect(texts.filter((text) => text !== 'Fix the login')).toEqual([
      'Initial prompt',
      'Initial reply',
      'Fix @README.md',
      'List the open TODOs',
      'Start with the cart',
      'Keep going',
      'Login fixed',
      `${ORCA_CONTEXT}Ask me first.\nList the open TODOs`,
      `${SOUL_UPDATE}Ask me first.\nList the open TODOs`,
      'Keep going'
    ])
  })

  it('does not rewrite a tool row whose end an earlier import saw', async () => {
    const { journal, sink, warnings, logger } = await openHarness()
    const importTool = async (status: 'in_progress' | 'completed') => {
      await catchUpAcpHistory({
        sessionId: SESSION,
        agent: 'opencode',
        providerSessionId: PROVIDER_SESSION,
        dialect: OPENCODE_DIALECT,
        identity: 'user-message-id',
        frames: [
          chunkFrame('user', 'msg_u1', 'Initial prompt'),
          chunkFrame('agent', 'msg_initial', 'Initial reply'),
          chunkFrame('user', 'msg_outside', 'List the files'),
          {
            method: 'session/update',
            params: {
              sessionId: PROVIDER_SESSION,
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'call-1',
                title: 'ls',
                kind: 'execute',
                status,
                rawInput: { command: 'ls' }
              }
            }
          }
        ],
        sink,
        assertCurrent: () => {},
        logger
      })
      return (await readTestJournalItems(journal)).find(({ body }) => body.kind === 'tool-call')
    }

    expect(await importTool('in_progress')).toMatchObject({
      revision: 1,
      body: { state: 'running' }
    })
    const ended = await importTool('completed')
    expect(ended).toMatchObject({
      revision: 2,
      body: { state: 'completed', completedAt: 1_700_000_000 }
    })
    expect(await importTool('completed')).toEqual(ended)
    expect(warnings).toEqual([])
  })

  it('splits >1,024 mixed native follow-ups, tombstones, and outside turns in order and stays idempotent', async () => {
    const { journal, sink, warnings, logger } = await openHarness({ withDividerForTurn: 'msg_u1' })
    const followupCount = 1_021
    const outsideReplyCount = 20
    // 1 divider tombstone + 1 followup turn + 1,021 follow-up rows = 1,023 ops before the outside
    // turn so its [turnRow, userOpener] pair straddles the 1,024-op single-batch boundary.
    const frames: AcpLoadHistoryFrame[] = [
      chunkFrame('user', 'msg_u1', 'Initial prompt'),
      chunkFrame('agent', 'msg_initial', 'Initial reply'),
      ...Array.from({ length: followupCount }, (_, i) =>
        chunkFrame('agent', `msg_followup_${i}`, `Follow-up ${i}`)
      ),
      chunkFrame('user', 'msg_outside_1', 'Outside prompt'),
      ...Array.from({ length: outsideReplyCount }, (_, i) =>
        chunkFrame('agent', `msg_outside_reply_${i}`, `Outside reply ${i}`)
      )
    ]

    await catchUpAcpHistory({
      sessionId: SESSION,
      agent: 'opencode',
      providerSessionId: PROVIDER_SESSION,
      dialect: OPENCODE_DIALECT,
      identity: 'user-message-id',
      frames,
      sink,
      assertCurrent: () => {},
      logger
    })

    expect(warnings).toEqual([])
    const afterFirst = await readTestJournalItems(journal)
    // Native (3) + followup turn (1) + 1,021 followups + outside turn (1) + outside user (1) + 20 outside replies = 1,047
    expect(afterFirst).toHaveLength(3 + 1 + followupCount + 2 + outsideReplyCount)
    expect(afterFirst.some((item) => item.body.kind === 'status')).toBe(false)
    const turns = afterFirst.flatMap((item) => readAgentJournalTurn(item.body) ?? [])
    expect(turns).toHaveLength(3)
    expect(turns.some((turn) => turn.turnId.includes('history-followup%3A'))).toBe(true)
    const texts = messageTexts(afterFirst)
    expect(texts[0]).toBe('Initial prompt')
    expect(texts[1]).toBe('Initial reply')
    expect(texts[2]).toBe('Follow-up 0')
    expect(texts[2 + followupCount - 1]).toBe(`Follow-up ${followupCount - 1}`)
    expect(texts[2 + followupCount]).toBe('Outside prompt')
    expect(texts.at(-1)).toBe(`Outside reply ${outsideReplyCount - 1}`)

    const cursorAfterFirst = await journal.reads.physicalCursor()
    await catchUpAcpHistory({
      sessionId: SESSION,
      agent: 'opencode',
      providerSessionId: PROVIDER_SESSION,
      dialect: OPENCODE_DIALECT,
      identity: 'user-message-id',
      frames,
      sink,
      assertCurrent: () => {},
      logger
    })
    expect(warnings).toEqual([])
    expect(await journal.reads.physicalCursor()).toEqual(cursorAfterFirst)
    expect(await readTestJournalItems(journal)).toHaveLength(afterFirst.length)
  })

  it('splits multi-MiB payloads across batches near the 16 MiB boundary and still rejects a single >16 MiB item without partial writes', async () => {
    const { journal, sink, warnings, logger } = await openHarness()
    const eightMiBNearBoundary = 'a'.repeat(8 * 1024 * 1024 - 512)
    // Two ~8 MiB messages (~16 MiB total plus envelope) plus a third 3 MiB message (~19 MiB total)
    // must split cleanly across batches without failing finish() or retainedBytes.
    const multiChunkFrames: AcpLoadHistoryFrame[] = [
      chunkFrame('user', 'msg_u1', 'Initial prompt'),
      chunkFrame('agent', 'msg_initial', 'Initial reply'),
      chunkFrame('agent', 'msg_big_1', eightMiBNearBoundary),
      chunkFrame('agent', 'msg_big_2', eightMiBNearBoundary),
      chunkFrame('user', 'msg_outside_big', 'Outside big prompt'),
      chunkFrame('agent', 'msg_big_3', 'b'.repeat(3 * 1024 * 1024))
    ]

    await catchUpAcpHistory({
      sessionId: SESSION,
      agent: 'opencode',
      providerSessionId: PROVIDER_SESSION,
      dialect: OPENCODE_DIALECT,
      identity: 'user-message-id',
      frames: multiChunkFrames,
      sink,
      assertCurrent: () => {},
      logger
    })
    expect(warnings).toEqual([])
    const itemsAfterMultiChunk = await readTestJournalItems(journal)
    expect(itemsAfterMultiChunk).toHaveLength(3 + 1 + 2 + 3)

    // A single item > 16 MiB must fail safely in prepare() with zero journal writes.
    const cursorBeforeOversized = await journal.reads.physicalCursor()
    await catchUpAcpHistory({
      sessionId: SESSION,
      agent: 'opencode',
      providerSessionId: PROVIDER_SESSION,
      dialect: OPENCODE_DIALECT,
      identity: 'user-message-id',
      frames: [
        ...multiChunkFrames,
        chunkFrame('user', 'msg_outside_oversized', 'Oversized prompt'),
        chunkFrame('agent', 'msg_oversized', 'z'.repeat(HISTORY_CATCH_UP_MAX_BYTES))
      ],
      sink,
      assertCurrent: () => {},
      logger
    })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.details?.reason).toBe('import-skipped')
    const error = warnings[0]?.details?.error
    expect(error).toBeInstanceOf(Error)
    if (error instanceof Error) {
      expect(error.message).toBe('too-large')
    }
    expect(await journal.reads.physicalCursor()).toEqual(cursorBeforeOversized)
    expect(await readTestJournalItems(journal)).toHaveLength(itemsAfterMultiChunk.length)
  })

  it('reopens an interrupted >1,024-op native follow-up under the same synthetic turn heading and stays idempotent', async () => {
    const { journal, sink, warnings, logger } = await openHarness()
    const followupCount = 1_050
    const frames: AcpLoadHistoryFrame[] = [
      chunkFrame('user', 'msg_u1', 'Initial prompt'),
      chunkFrame('agent', 'msg_initial', 'Initial reply'),
      ...Array.from({ length: followupCount }, (_, i) =>
        chunkFrame('agent', `msg_followup_${i}`, `Follow-up ${i}`)
      )
    ]

    const abortController = new AbortController()
    let commits = 0
    const interruptingSink: typeof sink = {
      ...sink,
      tryAppendTransition: (transition) => {
        if (commits >= 1) {
          abortController.abort(new Error('simulated-disconnect'))
          return { accepted: false, reason: 'closed' }
        }
        commits++
        return sink.tryAppendTransition!(transition)
      }
    }

    await catchUpAcpHistory({
      sessionId: SESSION,
      agent: 'opencode',
      providerSessionId: PROVIDER_SESSION,
      dialect: OPENCODE_DIALECT,
      identity: 'user-message-id',
      frames,
      sink: interruptingSink,
      signal: abortController.signal,
      assertCurrent: () => {},
      logger
    })
    expect(commits).toBe(1)
    const partial = await readTestJournalItems(journal)
    // Native (3) + followup turn (1) + first 1,023 follow-up rows = 1,027.
    expect(partial).toHaveLength(3 + 1_024)
    const firstHeading = partial.find((item) =>
      readAgentJournalTurn(item.body)?.turnId.includes('history-followup%3A')
    )
    expect(firstHeading).toBeDefined()

    warnings.length = 0
    await catchUpAcpHistory({
      sessionId: SESSION,
      agent: 'opencode',
      providerSessionId: PROVIDER_SESSION,
      dialect: OPENCODE_DIALECT,
      identity: 'user-message-id',
      frames,
      sink,
      assertCurrent: () => {},
      logger
    })
    expect(warnings).toEqual([])
    const resumed = await readTestJournalItems(journal)
    const followupTurns = resumed.filter((item) =>
      readAgentJournalTurn(item.body)?.turnId.includes('history-followup%3A')
    )
    expect(followupTurns).toHaveLength(1)
    expect(followupTurns[0]!.itemId).toBe(firstHeading!.itemId)
    expect(resumed).toHaveLength(3 + 1 + followupCount)
    const followupMessages = resumed.filter(
      (item) =>
        item.body.kind === 'message' &&
        item.body.role === 'assistant' &&
        item.body.blocks.some((b) => b.type === 'text' && b.text.startsWith('Follow-up '))
    )
    expect(followupMessages).toHaveLength(followupCount)
    expect(
      followupMessages.every(
        (item) =>
          item.turnScope?.kind === 'turn' && item.turnScope.turnItemId === firstHeading!.itemId
      )
    ).toBe(true)

    const cursorAfterResume = await journal.reads.physicalCursor()
    await catchUpAcpHistory({
      sessionId: SESSION,
      agent: 'opencode',
      providerSessionId: PROVIDER_SESSION,
      dialect: OPENCODE_DIALECT,
      identity: 'user-message-id',
      frames,
      sink,
      assertCurrent: () => {},
      logger
    })
    expect(warnings).toEqual([])
    expect(await journal.reads.physicalCursor()).toEqual(cursorAfterResume)
  })
})
