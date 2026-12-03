import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import { beginSubmissionHandover } from './structured-agent-session-handover'

const COMPACT: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: '/compact' }],
  command: { name: 'compact' }
}

it('a command the session refuses never reaches the turn context', async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'orca-command-handover-'))
  try {
    const database = await openTestAgentSessionDatabase(stateDirectory)
    const record = agentSessionRecordFixture()
    const journal = await AgentSessionJournal.open({
      database,
      identity: {
        sessionId: record.sessionId,
        workspaceId: record.location.workspaceId,
        hostId: 'local',
        agent: record.provider,
        providerHandle: claudeProviderHandle('provider-session-alpha-1', null)
      }
    })
    try {
      await journal.appendSubmission({
        clientMessageId: 'compact-1',
        payloadFingerprint: 'fp',
        body: COMPACT,
        fence: 1
      })
      const submission: AgentJournalSubmission = {
        clientMessageId: 'compact-1',
        fence: 1,
        payloadFingerprint: 'fp',
        dispatchState: 'pending',
        providerItemId: null,
        reason: null,
        source: { kind: 'user' },
        submittedAt: 2,
        resolvedAt: null
      }
      const heard: AgentJournalMessageItem[] = []
      const ctx = {
        sessionId: record.sessionId,
        journal,
        fence: 1,
        adapter: {},
        // This agent can't compact, so the session refuses the command.
        agents: { capabilities: () => undefined },
        failureTextContext: { agentName: 'Claude', kind: 'local' },
        record: () => record,
        childWork: () => undefined,
        childWorkOpen: () => false,
        now: () => 2,
        turnContext: {
          plan: async () => null,
          handedOver: (_: string, message: AgentJournalMessageItem) => heard.push(message)
        }
      }
      const pending = await beginSubmissionHandover(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused command reads only these members.
        ctx as unknown as Parameters<typeof beginSubmissionHandover>[0],
        submission,
        () => true,
        () => true
      )
      expect(pending).toBeNull()
      expect((await journal.reads.submission('compact-1'))?.dispatchState).toBe('rejected')
      expect(heard).toEqual([])
    } finally {
      await journal.close()
    }
  } finally {
    await closeTestAgentSessionDatabase(stateDirectory)
    await rm(stateDirectory, { recursive: true, force: true })
  }
})
