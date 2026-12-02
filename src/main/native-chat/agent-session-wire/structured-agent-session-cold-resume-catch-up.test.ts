import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { agentSessionRecordFixture } from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { AgentSessionProviderHandleLink } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { messageWords } from '../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { replacementOwingCatchUp } from './structured-agent-session-replacement-catch-up'
import { restartContinuationBody } from './recovery/structured-agent-session-restart-continuation-envelope'
import { structuredAgentSessionRideAlong } from './structured-agent-session-ride-along'

it('carries bounded earlier history once into a host restart continuation after a restore-failed replacement', async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'orca-cold-resume-catch-up-'))
  const record = agentSessionRecordFixture()
  const { sessionId } = record
  const replacement: AgentSessionProviderHandleLink = {
    linkId: 'cold-replacement',
    origin: 'created',
    mintedAtFence: 2,
    observedAt: 2,
    handle: { transport: 'acp', agent: 'antigravity', nativeId: 'replacement-native' },
    replaces: { reason: 'restore-failed', key: 'lost-conversation', replacedAt: 2 }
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
        {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Inspect the build scripts and summarize failures.' }]
        },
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

      const followUpBody: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Continue with the next check.' }]
      }
      const followUp = structuredAgentSessionRideAlong(
        { sessionId, journal, record: () => record },
        { ...continuationSubmission, clientMessageId: 'follow-up-1', source: { kind: 'user' } },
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

it('skips late catch-up on a pre-existing restore-failed replacement that already exchanged turns', async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'orca-cold-resume-upgraded-'))
  const record = agentSessionRecordFixture()
  const { sessionId } = record
  const replacement: AgentSessionProviderHandleLink = {
    linkId: 'pre-upgrade-replacement',
    origin: 'created',
    mintedAtFence: 2,
    observedAt: 200,
    handle: { transport: 'acp', agent: 'antigravity', nativeId: 'replacement-native' },
    replaces: { reason: 'restore-failed', key: 'lost-conversation', replacedAt: 200 }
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
        { provider: 'orca', clientMessageId: 'old-msg' },
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Old pre-replacement' }] },
        { fence: 1, turnScope: scope }
      )
      await journal.appendItem(
        { provider: 'orca', clientMessageId: 'post-replacement-turn' },
        {
          kind: 'turn',
          turnId: 'turn-after',
          state: 'completed',
          startedAt: 300,
          completedAt: 350
        },
        { fence: 2, turnScope: scope }
      )
      const nextBody: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'New message after upgrade.' }]
      }
      const next = structuredAgentSessionRideAlong(
        { sessionId, journal, record: () => record },
        {
          clientMessageId: 'after-upgrade-1',
          fence: 3,
          payloadFingerprint: 'fp-upgrade',
          dispatchState: 'pending',
          providerItemId: null,
          reason: null,
          source: { kind: 'user' },
          submittedAt: 500,
          resolvedAt: null
        },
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
