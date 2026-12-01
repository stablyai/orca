import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionJournalIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import {
  agentJournalTurnBody,
  readAgentJournalTurn
} from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { readTestJournalItems } from '../../native-chat/agent-session-journal/journal-observation.test-support'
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
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { ACP_HANDLE_TRANSPORT } from '../session/acp-structured-agent-definitions'
import { acpNamedTextKey } from '../timeline/acp-turn-messages'
import { catchUpAcpHistory } from './acp-history-catch-up'
import type { AcpLoadHistoryFrame } from './acp-history-replay'

const SESSION = 'session-acp-catch-up-batches'
const PROVIDER_SESSION = 'ses_opencode_batches'
const OPENCODE_DIALECT = acpLaunchSpecFor('opencode')!.dialect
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

function messageTexts(items: readonly AgentJournalRenderItem[]): string[] {
  return items.flatMap((item) =>
    item.body.kind === 'message'
      ? item.body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
      : []
  )
}

describe('ACP history catch-up batch splitting', () => {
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

  it('recovers cleanly on reopen if interrupted between batches where an outside turn starts at the 1,024-op boundary', async () => {
    const { journal, sink, warnings, logger } = await openHarness()
    const followupCount = 1_022
    // 1 followup turn + 1,022 follow-up rows = 1,023 ops before outside turn [turnRow, userOpener].
    const frames: AcpLoadHistoryFrame[] = [
      chunkFrame('user', 'msg_u1', 'Initial prompt'),
      chunkFrame('agent', 'msg_initial', 'Initial reply'),
      ...Array.from({ length: followupCount }, (_, i) =>
        chunkFrame('agent', `msg_followup_${i}`, `Follow-up ${i}`)
      ),
      chunkFrame('user', 'msg_outside_1', 'Outside prompt'),
      chunkFrame('agent', 'msg_outside_reply', 'Outside reply')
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
    // First batch committed the follow-up turn + 1,022 follow-ups, NOT an orphaned outside turn row.
    const partial = await readTestJournalItems(journal)
    expect(partial).toHaveLength(3 + 1 + followupCount)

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
    const final = await readTestJournalItems(journal)
    expect(final).toHaveLength(3 + 1 + followupCount + 3)
    expect(messageTexts(final).slice(-2)).toEqual(['Outside prompt', 'Outside reply'])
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

  it('reopens an interrupted >16 MiB native follow-up under the same synthetic turn heading', async () => {
    const { journal, sink, warnings, logger } = await openHarness()
    const nineMiB = 'x'.repeat(9 * 1024 * 1024)
    const frames: AcpLoadHistoryFrame[] = [
      chunkFrame('user', 'msg_u1', 'Initial prompt'),
      chunkFrame('agent', 'msg_initial', 'Initial reply'),
      chunkFrame('agent', 'msg_big_followup_1', nineMiB),
      chunkFrame('agent', 'msg_big_followup_2', nineMiB)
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
    expect(partial).toHaveLength(3 + 1 + 1)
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
    expect(resumed).toHaveLength(3 + 1 + 2)
    const bigMessages = resumed.filter(
      (item) =>
        item.body.kind === 'message' &&
        item.body.blocks.some((b) => b.type === 'text' && b.text === nineMiB)
    )
    expect(bigMessages).toHaveLength(2)
    expect(
      bigMessages.every(
        (item) =>
          item.turnScope?.kind === 'turn' && item.turnScope.turnItemId === firstHeading!.itemId
      )
    ).toBe(true)
  })
})
