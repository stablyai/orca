import { describe, expect, it } from 'vitest'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { projectAgentIdentity } from './agent-identity-projection'

const NOW = 40_000

function record() {
  const stored = agentSessionRecordFixture(
    agentSessionLeaseFixture({
      ownerProcess: {
        hostId: 'local',
        pid: 4242,
        processStartTimeMs: null,
        spawnToken: 'private-owner-token',
        runtime: 'runtime-current'
      }
    })
  )
  stored.options = { model: 'selected-model' }
  stored.launchedAccount = {
    fence: 7,
    accountHome: stored.accountHome,
    accountId: 'account-reference'
  }
  return stored
}

describe('public identity evidence boundaries', () => {
  it('keeps selection separate from applied and provider-confirmed observations without exposing secrets', () => {
    const view = agentSessionConversationView(record())
    const result = projectAgentIdentity('root', view, 'runtime-current', NOW, {
      fence: 7,
      applied: { model: 'applied-model', observedAt: 31_000, inputId: 'input-1' },
      reported: { model: 'reported-model', observedAt: 32_000, confirmed: true }
    })
    expect(result.model.selected).toEqual({
      state: 'known',
      value: 'selected-model',
      origin: 'stored-option',
      sourceObservedAt: null
    })
    expect(result.model.applied.value).toBe('applied-model')
    expect(result.model.reported.value).toBe('reported-model')
    expect(result.model.confirmed.sourceObservedAt).toBe(32_000)
    expect(result.lease.live).toBe(true)
    expect(result.account.value).toBe('account-reference')
    expect(result.nativeSession.value?.id).toBe('provider-session-alpha-1')
    const wire = JSON.stringify(result)
    expect(wire).not.toContain('/home/user/.claude')
    expect(wire).not.toContain('private-owner-token')
    expect(wire).not.toContain('reservedSpawnToken')
    expect(wire).not.toContain('resumeCursor')
  })

  it('does not promote stored selection to execution or invent a missing account reference', () => {
    const stored = record()
    delete stored.launchedAccount
    const result = projectAgentIdentity(
      'root',
      agentSessionConversationView(stored),
      'runtime-current',
      NOW,
      { fence: 7, applied: null, reported: null }
    )
    expect(result.model.selected.value).toBe('selected-model')
    expect(result.model.applied.state).toBe('unknown')
    expect(result.model.reported.state).toBe('unknown')
    expect(result.model.confirmed.state).toBe('unknown')
    expect(result.account.state).toBe('unknown')
    expect(result.callerAttestation).toBe('not-provided')
  })

  it('drops execution, account and native proof from a replaced owner while preserving selected intent', () => {
    const view = agentSessionConversationView(record())
    const result = projectAgentIdentity('root', view, 'runtime-restarted', NOW, {
      fence: 7,
      applied: { model: 'old-model', observedAt: 31_000, inputId: null },
      reported: null
    })
    expect(result.lease.refusal).toBe('owner_runtime_not_current')
    expect(result.lease.live).toBe(false)
    expect(result.model.applied.state).toBe('unknown')
    expect(result.account.state).toBe('unknown')
    expect(result.nativeSession.state).toBe('unknown')
  })

  it('refuses expired and unreconciled ownership and mismatched child fences', () => {
    const stored = record()
    stored.lease.leaseDeadlineAt = NOW
    const expired = projectAgentIdentity(
      'root',
      agentSessionConversationView(stored),
      'runtime-current',
      NOW,
      { fence: 7, applied: null, reported: null }
    )
    expect(expired.lease.refusal).toBe('lease_expired')
    stored.lease.leaseDeadlineAt = 60_000
    stored.lease.unreconciled = true
    expect(
      projectAgentIdentity(
        'root',
        agentSessionConversationView(stored),
        'runtime-current',
        NOW,
        null
      ).lease.refusal
    ).toBe('lease_not_live')
    stored.lease.unreconciled = false
    expect(
      projectAgentIdentity('root', agentSessionConversationView(stored), 'runtime-current', NOW, {
        fence: 8,
        applied: null,
        reported: null
      }).lease.refusal
    ).toBe('current_child_not_observed')
  })

  it('does not disclose account directories, native cursors or an unproved native successor', () => {
    const stored = record()
    stored.launchedAccount = {
      fence: 6,
      accountHome: stored.accountHome,
      accountId: 'account-reference'
    }
    stored.lease.provenHandleLinkId = 'other-link'
    const result = projectAgentIdentity(
      'root',
      agentSessionConversationView(stored),
      'runtime-current',
      NOW,
      { fence: 7, applied: null, reported: null }
    )
    expect(result.account.state).toBe('unknown')
    expect(result.nativeSession.state).toBe('unknown')
    expect(JSON.stringify(result)).not.toContain('/home/user/.claude')
  })
})
