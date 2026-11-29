import { describe, expect, it } from 'vitest'
import { releaseAgentSessionOwnerAfterSurfaceClose } from './agent-session-surface-release-transition'
import { isPersistedAgentSessionObservationRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  encodeAgentSessionRecord,
  decodePersistedAgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'

describe('why Orca retired a resting agent', () => {
  it('lands on the released lease’s death evidence and reads back from storage', () => {
    const record = agentSessionRecordFixture()
    const released = releaseAgentSessionOwnerAfterSurfaceClose({
      record,
      expectedFence: record.lease.runtimeFence,
      now: 50_000,
      exitReason: 'exit 0',
      orcaRetired: 'idle'
    })
    expect(released.lease.deathEvidence).toMatchObject({ orcaRetired: 'idle', detail: 'exit 0' })
    const stored = JSON.parse(JSON.stringify(encodeAgentSessionRecord(released)))
    expect(isPersistedAgentSessionObservationRecord(stored)).toBe(true)
    expect(decodePersistedAgentSessionRecord(stored).record.lease.deathEvidence?.orcaRetired).toBe(
      'idle'
    )
  })

  it('is absent when nothing retired it', () => {
    const record = agentSessionRecordFixture()
    const released = releaseAgentSessionOwnerAfterSurfaceClose({
      record,
      expectedFence: record.lease.runtimeFence,
      now: 50_000
    })
    expect(released.lease.deathEvidence).not.toHaveProperty('orcaRetired')
  })

  it('keeps a retirement a newer build names, so its record is never set aside', () => {
    const live = agentSessionRecordFixture()
    const released = releaseAgentSessionOwnerAfterSurfaceClose({
      record: live,
      expectedFence: live.lease.runtimeFence,
      now: 50_000,
      orcaRetired: 'idle'
    })
    const withEvidence = (orcaRetired: string) =>
      JSON.parse(
        JSON.stringify(
          encodeAgentSessionRecord({
            ...released,
            lease: {
              ...released.lease,
              deathEvidence: { ...released.lease.deathEvidence!, orcaRetired }
            }
          })
        )
      )
    expect(isPersistedAgentSessionObservationRecord(withEvidence('newer-build-cause'))).toBe(true)
    expect(isPersistedAgentSessionObservationRecord(withEvidence('x'.repeat(10_000)))).toBe(false)
  })
})
