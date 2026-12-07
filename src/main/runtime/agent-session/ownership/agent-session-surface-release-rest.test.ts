import { describe, expect, it } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  decodePersistedAgentSessionRecord,
  encodeAgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import {
  agentSessionRecordRestValid,
  agentSessionRestValid
} from '../../../../shared/agent-session/lifecycle/leases/agent-session-rested-at'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { releaseAgentSessionOwnerAfterSurfaceClose } from './agent-session-surface-release-transition'

const NOW = 50_000

function liveAt(fence: number, base: AgentSessionRecord = agentSessionRecordFixture()) {
  return { ...base, lease: agentSessionLeaseFixture({ runtimeFence: fence }) }
}

function release(record: AgentSessionRecord, rested?: true): AgentSessionRecord {
  return releaseAgentSessionOwnerAfterSurfaceClose({
    record,
    expectedFence: record.lease.runtimeFence,
    now: NOW,
    ...(rested ? { rested } : {})
  })
}

/** Through the row codec, as a restart or another build reads it. */
function stored(record: AgentSessionRecord): AgentSessionRecord {
  const row = JSON.parse(JSON.stringify(encodeAgentSessionRecord(record)))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a row this build just encoded decodes to a full record.
  return decodePersistedAgentSessionRecord(row).record as AgentSessionRecord
}

describe('a rest recorded beside its release', () => {
  it('binds the rest to the released owner and the fence its release set', () => {
    const rested = release(liveAt(7), true)
    expect(rested.restedAt).toEqual({ at: NOW, ownerFence: 7, releasedFence: 8 })
    expect(rested.lease).toMatchObject({ runtimeFence: 8, claimStatus: 'released' })
    expect(rested.lease.deathEvidence?.ownerFence).toBe(7)
    expect(agentSessionRecordRestValid(rested)).toBe(true)
    // Overlay sites read the conversation view; the rule is the same there.
    expect(agentSessionRestValid(agentSessionConversationView(rested))).toBe(true)
  })

  it('records nothing for any other release', () => {
    const released = release(liveAt(7))
    expect(released.restedAt).toBeUndefined()
    expect(agentSessionRecordRestValid(released)).toBe(false)
  })

  it('survives a restart through the row codec', () => {
    expect(agentSessionRecordRestValid(stored(release(liveAt(7), true)))).toBe(true)
  })

  it('drops a malformed rest on read and asks for a writeback', () => {
    const row = JSON.parse(JSON.stringify(encodeAgentSessionRecord(release(liveAt(7)))))
    const decoded = decodePersistedAgentSessionRecord({ ...row, restedAt: { at: 'soon' } })
    expect(decoded.record).not.toHaveProperty('restedAt')
    expect(decoded.normalized).toBe(true)
  })

  it('goes stale once any later owner moves the lease, even from a build that keeps the field unread', () => {
    const rested = stored(release(liveAt(7), true))
    // An older build resumes it at a higher fence; it does not know the field and keeps it.
    const oldBuildOwner = stored({
      ...rested,
      lease: agentSessionLeaseFixture({ runtimeFence: 9 })
    })
    expect(oldBuildOwner.restedAt).toEqual(rested.restedAt)
    expect(agentSessionRecordRestValid(oldBuildOwner)).toBe(false)
    // That owner then dies unexpectedly; its release names its own fence, not the rest's.
    const died = stored(release(oldBuildOwner))
    expect(died.restedAt).toEqual(rested.restedAt)
    expect(died.lease.claimStatus).toBe('released')
    expect(agentSessionRecordRestValid(died)).toBe(false)
  })

  it('goes stale on a reservation, which moves the fence without an owner', () => {
    const rested = release(liveAt(7), true)
    const reserved: AgentSessionRecord = {
      ...rested,
      lease: {
        ...rested.lease,
        runtimeFence: 9,
        claimStatus: 'reserved',
        deathEvidence: null
      }
    }
    expect(agentSessionRecordRestValid(reserved)).toBe(false)
  })

  it('reads a worker rested before this build as exited: it has no rest', () => {
    const before = release(liveAt(7))
    expect(agentSessionRecordRestValid(stored(before))).toBe(false)
  })
})
