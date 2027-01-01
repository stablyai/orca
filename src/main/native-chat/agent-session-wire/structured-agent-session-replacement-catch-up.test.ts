import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { AgentSessionProviderHandleLink } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { messageWords } from '#shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { AgentSessionJournal } from '../agent-session-journal/store/journal-store'
import { createReplacementCatchUpFailureTracker } from './structured-agent-session-replacement-catch-up'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '#shared/agent-session/journal/agent-session-turn-notice'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { structuredAgentSessionRideAlong } from './structured-agent-session-ride-along'

it('carries the earlier journal once for a replacement, including after it has been resumed', async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'orca-replacement-context-'))
  const record = agentSessionRecordFixture(
    agentSessionLeaseFixture({ sessionId: 'bot-group-member-replacement' })
  )
  const { sessionId } = record
  const replacement: AgentSessionProviderHandleLink = {
    linkId: 'replacement',
    origin: 'created',
    mintedAtFence: 2,
    observedAt: 2,
    handle: { transport: 'acp', agent: 'antigravity', nativeId: 'replacement-native' },
    replaces: { reason: 'backend-changed', key: 'old-conversation', replacedAt: 2 }
  }
  record.provider = 'antigravity'
  record.providerHandleChain = [replacement]
  const message = (
    text: string,
    role: AgentJournalMessageItem['role'] = 'user'
  ): AgentJournalMessageItem => ({
    kind: 'message',
    role,
    blocks: [{ type: 'text', text }]
  })
  const submission = (clientMessageId: string): AgentJournalSubmission => ({
    clientMessageId,
    fence: 2,
    payloadFingerprint: 'fingerprint',
    dispatchState: 'pending',
    providerItemId: null,
    reason: null,
    source: { kind: 'user' },
    submittedAt: 2,
    resolvedAt: null
  })
  try {
    const database = await openTestAgentSessionDatabase(stateDirectory)
    const journal = await AgentSessionJournal.open({
      database,
      identity: {
        sessionId,
        workspaceId: record.location.workspaceId,
        hostId: 'local',
        agent: 'antigravity',
        providerHandle: replacement.handle
      }
    })
    try {
      const scope = AGENT_JOURNAL_THREAD_SCOPE
      await journal.appendItem(
        { provider: 'orca', clientMessageId: 'earlier' },
        message('Earlier saved message'),
        {
          fence: 1,
          turnScope: scope
        }
      )
      await journal.appendItem(
        { provider: 'orca', clientMessageId: 'retry' },
        message('Current user message'),
        {
          fence: 1,
          turnScope: scope
        }
      )
      await journal.appendItem(
        { provider: 'orca', clientMessageId: 'after' },
        message('After replacement', 'assistant'),
        {
          fence: 2,
          turnScope: scope
        }
      )
      const claim = async (
        id: string,
        body: AgentJournalMessageItem,
        fence: number,
        signal?: AbortSignal
      ) => {
        const rideAlong = structuredAgentSessionRideAlong(
          { sessionId, journal, record: () => record },
          submission(id),
          body
        )
        await rideAlong.claim(fence, scope)
        await rideAlong.prepareCatchUp(signal)
        return rideAlong
      }
      // Direct room resends have neither a personal source nor a host continuation origin.
      const resend = { ...message('Review the build'), origin: 'automation-run' as const }
      const roomWake = structuredAgentSessionRideAlong(
        { sessionId, journal, record: () => record },
        { ...submission('room-resend'), source: undefined },
        resend
      )
      await roomWake.claim(2, scope)
      await roomWake.prepareCatchUp()
      expect(messageWords(roomWake.outgoing(resend))).toContain('[user] Earlier saved message')

      const abortedController = new AbortController()
      abortedController.abort()
      const cancelled = await claim('cancelled', message('Cancelled'), 2, abortedController.signal)
      expect(cancelled.outgoing(message('Cancelled'))).toEqual(message('Cancelled'))
      const aborted = await claim('first', message('Refused input'), 2)
      expect(messageWords(aborted.outgoing(message('Refused input')))).toContain(
        'Earlier saved message'
      )
      record.providerHandleChain = [
        replacement,
        {
          ...replacement,
          origin: 'resumed',
          linkId: 'resumed',
          mintedAtFence: 3,
          replaces: undefined
        }
      ]
      const body = message('Current user message')
      const retry = await claim('retry', body, 3)
      const carried = messageWords(retry.outgoing(body))
      expect(carried).toContain('[user] Earlier saved message')
      expect(carried).not.toContain('After replacement')
      expect(carried.match(/Current user message/g)).toHaveLength(1)
      await retry.taken(3)
      const later = message('Later input')
      const delivered = await claim('later', later, 3)
      expect(delivered.outgoing(later)).toEqual(later)

      // Transient failure on send 1 writes no receipt; recovery on send 2 delivers catch-up and writes readWith receipt.
      const transientLink: AgentSessionProviderHandleLink = {
        ...replacement,
        linkId: 'replacement-transient',
        mintedAtFence: 4
      }
      record.providerHandleChain = [...record.providerHandleChain, transientLink]
      const appRunTracker = createReplacementCatchUpFailureTracker()
      let transientReads = 0
      const realContinuationContext = journal.reads.continuationContext.bind(journal.reads)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ride-along uses just the supplied journal members.
      const transientJournal = {
        retainedHandoffs: journal.retainedHandoffs,
        stateDirectory: journal.stateDirectory,
        appendItem: journal.appendItem.bind(journal),
        reads: {
          ...journal.reads,
          continuationContext: async (
            boundary?: Parameters<typeof realContinuationContext>[0],
            signal?: AbortSignal
          ) => {
            if (signal?.aborted) {
              throw signal.reason
            }
            transientReads += 1
            if (transientReads === 1) {
              throw new Error('journal reader startup timeout')
            }
            return realContinuationContext(boundary, signal)
          }
        }
      } as unknown as AgentSessionJournal
      const firstFail = structuredAgentSessionRideAlong(
        {
          sessionId,
          journal: transientJournal,
          record: () => record,
          catchUpFailures: appRunTracker
        },
        submission('fail-1'),
        later
      )
      await firstFail.claim(4, scope)
      await firstFail.prepareCatchUp()
      expect(firstFail.outgoing(later)).toEqual(later)
      await firstFail.taken(4)
      expect(
        await journal.reads.itemBody(
          agentJournalSubmissionKey('history-catch-up:replacement-transient')
        )
      ).toBeNull()
      expect(
        await journal.reads.itemBody(
          agentJournalSubmissionKey('history-catch-up-skipped:replacement-transient')
        )
      ).toBeNull()
      await journal.appendItem({ provider: 'orca', clientMessageId: 'fail-2' }, later, {
        fence: 4,
        turnScope: scope
      })
      const recoveredTry = structuredAgentSessionRideAlong(
        {
          sessionId,
          journal: transientJournal,
          record: () => record,
          catchUpFailures: appRunTracker
        },
        submission('fail-2'),
        later
      )
      await recoveredTry.claim(4, scope)
      await recoveredTry.prepareCatchUp()
      expect(messageWords(recoveredTry.outgoing(later))).toContain('[user] Earlier saved message')
      await recoveredTry.taken(4)
      expect(
        await journal.reads.itemBody(
          agentJournalSubmissionKey('history-catch-up:replacement-transient')
        )
      ).toEqual({
        kind: 'status',
        text: '',
        presentation: 'history-catch-up',
        readWith: 'fail-2'
      })
      const afterRecovered = structuredAgentSessionRideAlong(
        {
          sessionId,
          journal: transientJournal,
          record: () => record,
          catchUpFailures: appRunTracker
        },
        submission('fail-3'),
        later
      )
      await afterRecovered.claim(4, scope)
      await afterRecovered.prepareCatchUp()
      expect(afterRecovered.outgoing(later)).toEqual(later)
      expect(transientReads).toBe(2)

      // 3 consecutive non-abort failures stop retrying for this app run and emit one visible warning note;
      // an aborted read never consumes an attempt; a fresh tracker (restart) retries cleanly on recovery.
      const brokenLink: AgentSessionProviderHandleLink = {
        ...replacement,
        linkId: 'replacement-broken',
        mintedAtFence: 4
      }
      record.providerHandleChain = [...record.providerHandleChain, brokenLink]
      let brokenReads = 0
      let readerRecovered = false
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ride-along uses just the supplied journal members.
      const brokenJournal = {
        retainedHandoffs: journal.retainedHandoffs,
        stateDirectory: journal.stateDirectory,
        appendItem: journal.appendItem.bind(journal),
        reads: {
          ...journal.reads,
          continuationContext: async (
            boundary?: Parameters<typeof realContinuationContext>[0],
            signal?: AbortSignal
          ) => {
            if (signal?.aborted) {
              throw signal.reason
            }
            brokenReads += 1
            if (!readerRecovered) {
              throw new Error('journal reader unavailable')
            }
            return realContinuationContext(boundary, signal)
          }
        }
      } as unknown as AgentSessionJournal
      const abortCtrl = new AbortController()
      abortCtrl.abort(new Error('cancelled'))
      const abortedAttempt = structuredAgentSessionRideAlong(
        {
          sessionId,
          journal: brokenJournal,
          record: () => record,
          catchUpFailures: appRunTracker
        },
        submission('broken-abort'),
        later
      )
      await abortedAttempt.claim(4, scope)
      await abortedAttempt.prepareCatchUp(abortCtrl.signal)
      await abortedAttempt.taken(4)
      expect(brokenReads).toBe(0)
      for (const id of ['broken-1', 'broken-2', 'broken-3', 'broken-4']) {
        const attempt = structuredAgentSessionRideAlong(
          {
            sessionId,
            journal: brokenJournal,
            record: () => record,
            catchUpFailures: appRunTracker
          },
          submission(id),
          later
        )
        await attempt.claim(4, scope)
        await attempt.prepareCatchUp()
        expect(attempt.outgoing(later)).toEqual(later)
        await attempt.taken(4)
      }
      expect(brokenReads).toBe(3)
      // Never persisted as a durable catch-up receipt.
      expect(
        await journal.reads.itemBody(
          agentJournalSubmissionKey('history-catch-up:replacement-broken')
        )
      ).toBeNull()
      // Visible warning status note emitted once on the 3rd failure.
      expect(
        await journal.reads.itemBody(
          agentJournalSubmissionKey('history-catch-up-skipped:replacement-broken')
        )
      ).toEqual({
        kind: 'status',
        tone: 'warning',
        presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
        text: 'Earlier messages could not be included right now. Restart Orca to retry loading them.'
      })
      // Fresh in-memory tracker (simulating Orca restart) retries cleanly and delivers catch-up on recovery.
      readerRecovered = true
      const afterRestartTracker = createReplacementCatchUpFailureTracker()
      const afterRestart = structuredAgentSessionRideAlong(
        {
          sessionId,
          journal: brokenJournal,
          record: () => record,
          catchUpFailures: afterRestartTracker
        },
        submission('broken-after-restart'),
        later
      )
      await afterRestart.claim(4, scope)
      await afterRestart.prepareCatchUp()
      expect(messageWords(afterRestart.outgoing(later))).toContain('[user] Earlier saved message')
      await afterRestart.taken(4)
      expect(brokenReads).toBe(4)
      expect(
        await journal.reads.itemBody(
          agentJournalSubmissionKey('history-catch-up:replacement-broken')
        )
      ).toEqual({
        kind: 'status',
        text: '',
        presentation: 'history-catch-up',
        readWith: 'broken-after-restart'
      })
      // Earlier saved transcript remains intact despite the export failure.
      expect(await journal.reads.itemBody('orca:earlier')).not.toBeNull()

      // Agent-sender turns (body.from) also carry replacement catch-up once and record the receipt.
      const agentTurnLink: AgentSessionProviderHandleLink = {
        ...replacement,
        linkId: 'replacement-agent-from',
        mintedAtFence: 5
      }
      record.providerHandleChain = [...record.providerHandleChain, agentTurnLink]
      const agentFromBody: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        from: { kind: 'agent', senders: [], orchestration: null },
        blocks: [{ type: 'text', text: 'Automation finished with status ok' }]
      }
      const agentSub: AgentJournalSubmission = {
        ...submission('agent-from-1'),
        fence: 5,
        source: { kind: 'agent' }
      }
      await journal.appendItem(
        { provider: 'orca', clientMessageId: 'agent-from-1' },
        agentFromBody,
        { fence: 5, turnScope: scope }
      )
      const agentRide = structuredAgentSessionRideAlong(
        { sessionId, journal, record: () => record },
        agentSub,
        agentFromBody
      )
      await agentRide.claim(5, scope)
      await agentRide.prepareCatchUp()
      const deliveredAgent = agentRide.outgoing(agentFromBody)
      expect(deliveredAgent.from).toEqual(agentFromBody.from)
      expect(messageWords(deliveredAgent)).toContain('[user] Earlier saved message')
      expect(messageWords(deliveredAgent)).toContain('Automation finished with status ok')
      await agentRide.taken(5)
      const agentRideAgain = structuredAgentSessionRideAlong(
        { sessionId, journal, record: () => record },
        { ...agentSub, clientMessageId: 'agent-from-2' },
        agentFromBody
      )
      await agentRideAgain.claim(5, scope)
      await agentRideAgain.prepareCatchUp()
      expect(agentRideAgain.outgoing(agentFromBody)).toEqual(agentFromBody)
    } finally {
      await journal.close()
    }
  } finally {
    await closeTestAgentSessionDatabase(stateDirectory)
    await rm(stateDirectory, { recursive: true, force: true })
  }
})

it('carries kept history once per portable context while its prompt remains', async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'orca-portable-catch-up-'))
  const record = agentSessionRecordFixture()
  const { sessionId } = record
  record.provider = 'pi'
  record.providerHandleChain = []
  record.providerContextBoundary = { operationId: 'rewind:rewind-op', afterFence: 1, clearedAt: 1 }
  record.rewind = {
    operationId: 'rewind-op',
    callerKey: 'caller',
    itemId: 'item',
    expectedEpoch: 'epoch',
    phase: 'completed',
    portable: true
  }
  const user = (text: string): AgentJournalMessageItem => ({
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }]
  })
  const submission = (clientMessageId: string): AgentJournalSubmission => ({
    clientMessageId,
    fence: 2,
    payloadFingerprint: 'fingerprint',
    dispatchState: 'pending',
    providerItemId: null,
    reason: null,
    source: { kind: 'user' },
    submittedAt: 2,
    resolvedAt: null
  })
  try {
    const database = await openTestAgentSessionDatabase(stateDirectory)
    const journal = await AgentSessionJournal.open({
      database,
      identity: {
        sessionId,
        workspaceId: record.location.workspaceId,
        hostId: 'local',
        agent: 'pi',
        providerHandle: null
      }
    })
    try {
      const send = async (id: string, text: string) => {
        await journal.appendItem({ provider: 'orca', clientMessageId: id }, user(text), {
          fence: 2,
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        })
        const rideAlong = structuredAgentSessionRideAlong(
          { sessionId, journal, record: () => record },
          submission(id),
          user(text)
        )
        await rideAlong.claim(2, AGENT_JOURNAL_THREAD_SCOPE)
        await rideAlong.prepareCatchUp()
        const words = messageWords(rideAlong.outgoing(user(text)))
        await rideAlong.taken(2)
        return words
      }
      // Rewound to the first message: nothing is kept, and later turns are never handed back.
      expect(await send('first', 'First after rewind')).toBe('First after rewind')
      expect(await send('second', 'Second message')).toBe('Second message')

      record.rewind = { ...record.rewind, operationId: 'rewind-again' }
      record.providerContextBoundary = {
        operationId: 'rewind:rewind-again',
        afterFence: 2,
        clearedAt: 2
      }
      const carried = await send('third', 'After the second rewind')
      expect(carried).toContain('Second message')
      expect(carried.endsWith('After the second rewind')).toBe(true)
      expect(await send('fourth', 'Next')).toBe('Next')
      const notice = await journal.reads.itemBody(
        agentJournalSubmissionKey('history-catch-up:rewind-rewind-again')
      )
      expect(notice).toMatchObject({
        presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
        text: 'Pi got the earlier conversation as context.',
        readWith: 'third'
      })

      delete record.providerContextBoundary
      record.forkedFrom = {
        sessionId: 'parent',
        itemId: 'reply',
        childBoundary: { kind: 'item', itemId: agentJournalSubmissionKey('fourth') },
        portable: true
      }
      expect(await send('carrier', 'Fork prompt')).toContain('Second message')
      expect(await send('later', 'Next')).toBe('Next')
      await journal.appendTombstone({ provider: 'orca', clientMessageId: 'later' }, { fence: 2 })
      expect(await send('replacement', 'Keep first')).toBe('Keep first')
      await journal.appendTombstone({ provider: 'orca', clientMessageId: 'carrier' }, { fence: 2 })
      expect(await send('edited', 'Edit first')).toContain('Second message')
      expect(await send('next', 'Continue')).toBe('Continue')

      await journal.appendTombstone({ provider: 'orca', clientMessageId: 'edited' }, { fence: 2 })
      expect(await send('pi-slash', '/my-skill go')).toBe('/my-skill go')
      record.provider = 'antigravity'
      expect(await send('compact', '/compact')).toBe('/compact')
      const slash = await send('slash', '/my-skill go')
      expect(slash).toContain('Second message')
      expect(slash.endsWith('\n\n/my-skill go')).toBe(true)
      expect(await send('after-slash', '/my-skill go')).toBe('/my-skill go')
    } finally {
      await journal.close()
    }
  } finally {
    await closeTestAgentSessionDatabase(stateDirectory)
    await rm(stateDirectory, { recursive: true, force: true })
  }
})
