import { expect, it } from 'vitest'
import { releaseLeaseOfEndedStructuredAgentSessionChild } from './structured-agent-session-child-close'
import { releaseAgentSessionOwnerAfterSurfaceClose } from '../../../runtime/agent-session/ownership/agent-session-surface-release-transition'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

it("keeps why Orca retired the agent when only the same-fence retry's release lands", async () => {
  let record: AgentSessionRecord = agentSessionRecordFixture()
  let failNext = true
  const store = {
    getRecord: () => record,
    updateRecord: async (
      _id: string,
      command: { args: Parameters<typeof releaseAgentSessionOwnerAfterSurfaceClose>[0] }
    ) => {
      if (failNext) {
        failNext = false
        throw new Error('disk full')
      }
      record = releaseAgentSessionOwnerAfterSurfaceClose({ ...command.args, record })
      return record
    }
  }
  const session = {
    journal: {},
    lastEndedChild: {
      generation: 'g1',
      fence: record.lease.runtimeFence,
      cause: 'evict',
      reason: null,
      duringStartup: false,
      rootGone: true,
      orcaRetired: 'restart'
    }
  }
  const context = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the release reads only the store and logger.
    deps: { store, logger: { warn: () => {} } } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the release reads only lastEndedChild and journal.
    sessions: new Map([['session-alpha-1', session]]) as never,
    now: () => 50_000
  }
  // The first write fails and leaves the lease held; the retry at the same fence releases it.
  expect(await releaseLeaseOfEndedStructuredAgentSessionChild(context, 'session-alpha-1')).toBe(
    true
  )
  expect(record.lease.claimStatus).toBe('live')
  expect(await releaseLeaseOfEndedStructuredAgentSessionChild(context, 'session-alpha-1')).toBe(
    false
  )
  expect(record.lease.deathEvidence).toMatchObject({ orcaRetired: 'restart' })
})
