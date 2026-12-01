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
import { structuredAgentSessionRideAlong } from './structured-agent-session-ride-along'

it('carries the earlier journal once for a replacement, including after it has been resumed', async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'orca-replacement-context-'))
  const record = agentSessionRecordFixture()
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

      // A failed export still records its receipt once the turn is taken so later sends don't repeat it.
      const brokenLink: AgentSessionProviderHandleLink = {
        ...replacement,
        linkId: 'replacement-broken',
        mintedAtFence: 4
      }
      record.providerHandleChain = [...record.providerHandleChain, brokenLink]
      let reads = 0
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ride-along uses only reads, stateDirectory, and appendItem.
      const failingJournal = {
        stateDirectory: journal.stateDirectory,
        appendItem: journal.appendItem.bind(journal),
        reads: {
          ...journal.reads,
          continuationContext: async () => {
            reads += 1
            throw new Error('journal reader reply exceeded 64 MiB')
          }
        }
      } as unknown as AgentSessionJournal
      const firstFail = structuredAgentSessionRideAlong(
        { sessionId, journal: failingJournal, record: () => record },
        submission('fail-1'),
        later
      )
      await firstFail.claim(4, scope)
      await firstFail.prepareCatchUp()
      expect(firstFail.outgoing(later)).toEqual(later)
      await firstFail.taken(4)
      const secondTry = structuredAgentSessionRideAlong(
        { sessionId, journal: failingJournal, record: () => record },
        submission('fail-2'),
        later
      )
      await secondTry.claim(4, scope)
      await secondTry.prepareCatchUp()
      expect(reads).toBe(1)
    } finally {
      await journal.close()
    }
  } finally {
    await closeTestAgentSessionDatabase(stateDirectory)
    await rm(stateDirectory, { recursive: true, force: true })
  }
})
