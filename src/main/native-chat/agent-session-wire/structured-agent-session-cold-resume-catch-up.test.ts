import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { agentSessionRecordFixture } from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { AgentSessionProviderHandleLink } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { messageWords } from '../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { AgentSessionJournal } from '../agent-session-journal/store/journal-store'
import { refuseQueuedCommand } from './delivery/structured-agent-session-queued-command-refusal'
import { STRUCTURED_AGENT_SESSION_COMPACT_COMMAND } from './operations/structured-agent-session-command-turn'
import {
  createReplacementCatchUpFailureTracker,
  replacementOwingCatchUp
} from './structured-agent-session-replacement-catch-up'
import { restartContinuationBody } from './recovery/structured-agent-session-restart-continuation-envelope'
import { structuredAgentSessionRideAlong } from './structured-agent-session-ride-along'

function userMessage(text: string): AgentJournalMessageItem {
  return { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
}

function userSubmission(clientMessageId: string, fence: number): AgentJournalSubmission {
  return {
    clientMessageId,
    fence,
    payloadFingerprint: `fp-${clientMessageId}`,
    dispatchState: 'pending',
    providerItemId: null,
    reason: null,
    source: { kind: 'user' },
    submittedAt: fence * 100,
    resolvedAt: null
  }
}

it('carries bounded earlier history once into a host restart continuation after a restore-failed-catch-up replacement', async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'orca-cold-resume-catch-up-'))
  const record = agentSessionRecordFixture()
  const { sessionId } = record
  const replacement: AgentSessionProviderHandleLink = {
    linkId: 'cold-replacement',
    origin: 'created',
    mintedAtFence: 2,
    observedAt: 2,
    handle: { transport: 'acp', agent: 'antigravity', nativeId: 'replacement-native' },
    replaces: { reason: 'restore-failed-catch-up', key: 'lost-conversation', replacedAt: 2 }
  }
  record.provider = 'antigravity'
  record.providerHandleChain = [replacement]
  expect(replacementOwingCatchUp(record)).toEqual(replacement)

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
        { provider: 'orca', clientMessageId: 'before-restart-user' },
        userMessage('Inspect the build scripts and summarize failures.'),
        { fence: 1, turnScope: scope }
      )
      await journal.appendItem(
        { provider: 'orca', clientMessageId: 'before-restart-assistant' },
        {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Checking package.json and CI scripts now.' }]
        },
        { fence: 1, turnScope: scope }
      )
      const continuationBody = restartContinuationBody({
        activity: { state: 'working', prompts: [], tasks: [] }
      })
      // Real restart continuations are host-originated without a user source (see sendPlan).
      const continuationSubmission: AgentJournalSubmission = {
        clientMessageId: 'restart-cont-1',
        fence: 2,
        origin: 'host',
        payloadFingerprint: 'fp-cont',
        dispatchState: 'pending',
        providerItemId: null,
        reason: null,
        submittedAt: 2,
        resolvedAt: null
      }
      const first = structuredAgentSessionRideAlong(
        { sessionId, journal, record: () => record },
        continuationSubmission,
        continuationBody
      )
      await first.claim(2, scope)
      await first.prepareCatchUp()
      const carried = messageWords(first.outgoing(continuationBody))
      expect(carried).toContain('Inspect the build scripts and summarize failures.')
      expect(carried).toContain('Checking package.json and CI scripts now.')
      expect(carried).toContain('Orca restarted.')
      await first.taken(2)

      const followUpBody = userMessage('Continue with the next check.')
      const followUp = structuredAgentSessionRideAlong(
        { sessionId, journal, record: () => record },
        userSubmission('follow-up-1', 2),
        followUpBody
      )
      await followUp.claim(2, scope)
      await followUp.prepareCatchUp()
      expect(messageWords(followUp.outgoing(followUpBody))).toBe('Continue with the next check.')
    } finally {
      await journal.close()
    }
  } finally {
    await closeTestAgentSessionDatabase(stateDirectory)
    await rm(stateDirectory, { recursive: true, force: true })
  }
})

it('skips history catch-up on a legacy restore-failed replacement', async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'orca-cold-resume-legacy-'))
  const record = agentSessionRecordFixture()
  const { sessionId } = record
  const replacement: AgentSessionProviderHandleLink = {
    linkId: 'legacy-replacement',
    origin: 'created',
    mintedAtFence: 2,
    observedAt: 200,
    handle: { transport: 'acp', agent: 'antigravity', nativeId: 'replacement-native' },
    replaces: { reason: 'restore-failed', key: 'lost-conversation', replacedAt: 200 }
  }
  record.provider = 'antigravity'
  record.providerHandleChain = [replacement]
  expect(replacementOwingCatchUp(record)).toBeUndefined()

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
        { provider: 'orca', clientMessageId: 'old-msg' },
        userMessage('Old pre-replacement context'),
        { fence: 1, turnScope: scope }
      )
      const nextBody = userMessage('New message after upgrade.')
      const next = structuredAgentSessionRideAlong(
        { sessionId, journal, record: () => record },
        userSubmission('after-upgrade-1', 3),
        nextBody
      )
      await next.claim(3, scope)
      await next.prepareCatchUp()
      expect(messageWords(next.outgoing(nextBody))).toBe('New message after upgrade.')
    } finally {
      await journal.close()
    }
  } finally {
    await closeTestAgentSessionDatabase(stateDirectory)
    await rm(stateDirectory, { recursive: true, force: true })
  }
})

it('preserves the 3-attempt catch-up retry budget for restore-failed-catch-up across /compact, refused queued commands, and transient read errors including restart', async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'orca-cold-resume-retry-budget-'))
  const record = agentSessionRecordFixture()
  const { sessionId } = record
  const replacement: AgentSessionProviderHandleLink = {
    linkId: 'fresh-catch-up-replacement',
    origin: 'created',
    mintedAtFence: 2,
    observedAt: 200,
    handle: { transport: 'acp', agent: 'antigravity', nativeId: 'replacement-native' },
    replaces: { reason: 'restore-failed-catch-up', key: 'lost-conversation', replacedAt: 200 }
  }
  record.provider = 'antigravity'
  record.providerHandleChain = [replacement]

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
        { provider: 'orca', clientMessageId: 'before-loss-user' },
        userMessage('Remember the release checklist before restart.'),
        { fence: 1, turnScope: scope }
      )

      // 1) A /compact command before the first ordinary message bypasses catch-up without consuming it.
      const compactBody: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: '/compact' }],
        command: { name: 'compact' }
      }
      const compactRideAlong = structuredAgentSessionRideAlong(
        { sessionId, journal, record: () => record },
        userSubmission('compact-before-first', 2),
        compactBody
      )
      await compactRideAlong.claim(2, scope)
      await compactRideAlong.prepareCatchUp()
      expect(compactRideAlong.outgoing(compactBody)).toEqual(compactBody)
      await compactRideAlong.taken(2)
      await journal.appendItem(
        { provider: 'orca', clientMessageId: 'compact-turn' },
        {
          kind: 'turn',
          turnId: 'turn-compact',
          state: 'completed',
          startedAt: 210,
          completedAt: 220
        },
        { fence: 2, turnScope: scope }
      )

      // 2) A locally refused queued command records a synthetic refusal turn without suppressing catch-up.
      const refusedBody: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: '/compact' }],
        command: { name: 'compact' }
      }
      await journal.appendSubmission({
        clientMessageId: 'refused-queued-cmd',
        fence: 2,
        origin: 'client',
        body: refusedBody,
        payloadFingerprint: 'fp-refused-queued-cmd'
      })
      const refusedSubmission: AgentJournalSubmission = {
        ...userSubmission('refused-queued-cmd', 2),
        queuedMessageId: 'queued-1'
      }
      const refusedFact = agentSessionFailureFact('agentCommandNotRunnable')
      await refuseQueuedCommand(
        {
          fence: 2,
          journal,
          now: () => 250,
          failureTextContext: { agentName: 'Antigravity' }
        },
        refusedSubmission,
        refusedFact,
        {
          state: 'rejected',
          ...agentSessionFailureWords(refusedFact, {
            agentName: 'Antigravity',
            command: STRUCTURED_AGENT_SESSION_COMPACT_COMMAND,
            surface: 'rejection'
          })
        },
        STRUCTURED_AGENT_SESSION_COMPACT_COMMAND
      )

      // 3) Transient history read errors spend the full 3-attempt per-run retry budget (not 1),
      //    and restart resets the budget so catch-up still delivers once on the next run.
      const run1Failures = createReplacementCatchUpFailureTracker()
      let readCalls = 0
      const readSpy = vi
        .spyOn(journal.reads, 'continuationContext')
        .mockImplementation(async () => {
          readCalls += 1
          throw new Error(`transient read error #${readCalls}`)
        })
      const skippedWarningKey = agentJournalSubmissionKey(
        `history-catch-up-skipped:${replacement.linkId}`
      )

      for (const attempt of [1, 2, 3]) {
        const body = userMessage(`Attempt ${attempt} during outage`)
        const rideAlong = structuredAgentSessionRideAlong(
          { sessionId, journal, record: () => record, catchUpFailures: run1Failures },
          userSubmission(`outage-msg-${attempt}`, 2),
          body
        )
        await rideAlong.claim(2, scope)
        await rideAlong.prepareCatchUp()
        expect(messageWords(rideAlong.outgoing(body))).toBe(`Attempt ${attempt} during outage`)
        await rideAlong.taken(2)
        await journal.appendItem(
          { provider: 'orca', clientMessageId: `outage-turn-${attempt}` },
          {
            kind: 'turn',
            turnId: `turn-outage-${attempt}`,
            state: 'completed',
            startedAt: 300 + attempt * 10,
            completedAt: 305 + attempt * 10
          },
          { fence: 2, turnScope: scope }
        )
        const warning = await journal.reads.itemBody(skippedWarningKey)
        if (attempt < 3) {
          expect(warning).toBeNull()
        } else {
          expect(warning).toMatchObject({ kind: 'status', tone: 'warning' })
        }
      }
      expect(readCalls).toBe(3)

      // A 4th attempt in the same app run respects the 3-attempt cap without hitting the reader again.
      const cappedBody = userMessage('Fourth attempt in same run')
      const capped = structuredAgentSessionRideAlong(
        { sessionId, journal, record: () => record, catchUpFailures: run1Failures },
        userSubmission('outage-msg-4', 2),
        cappedBody
      )
      await capped.claim(2, scope)
      await capped.prepareCatchUp()
      expect(readCalls).toBe(3)
      expect(messageWords(capped.outgoing(cappedBody))).toBe('Fourth attempt in same run')

      // After restart (fresh in-memory failure tracker), the replacement still delivers earlier history once.
      readSpy.mockRestore()
      const run2Failures = createReplacementCatchUpFailureTracker()
      const recoveredBody = userMessage('Continue after restart.')
      const recovered = structuredAgentSessionRideAlong(
        { sessionId, journal, record: () => record, catchUpFailures: run2Failures },
        userSubmission('after-restart-1', 3),
        recoveredBody
      )
      await recovered.claim(3, scope)
      await recovered.prepareCatchUp()
      const delivered = messageWords(recovered.outgoing(recoveredBody))
      expect(delivered).toContain('Remember the release checklist before restart.')
      expect(delivered).toContain('Continue after restart.')
      await recovered.taken(3)

      const subsequentBody = userMessage('No duplicate history.')
      const subsequent = structuredAgentSessionRideAlong(
        { sessionId, journal, record: () => record, catchUpFailures: run2Failures },
        userSubmission('after-restart-2', 3),
        subsequentBody
      )
      await subsequent.claim(3, scope)
      await subsequent.prepareCatchUp()
      expect(messageWords(subsequent.outgoing(subsequentBody))).toBe('No duplicate history.')
    } finally {
      await journal.close()
    }
  } finally {
    await closeTestAgentSessionDatabase(stateDirectory)
    await rm(stateDirectory, { recursive: true, force: true })
  }
})
