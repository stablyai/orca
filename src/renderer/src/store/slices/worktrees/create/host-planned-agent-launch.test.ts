import { describe, expect, it } from 'vitest'
import type { WorktreeCreateRequest } from './worktree-create-payload'
import { assertLegacyHostSetupApproved } from './host-planned-agent-launch'

function request(overrides: Partial<WorktreeCreateRequest> = {}): WorktreeCreateRequest {
  return {
    repoId: 'repo',
    name: 'workspace',
    setupDecision: 'inherit',
    ...overrides
  } as WorktreeCreateRequest
}

describe('assertLegacyHostSetupApproved', () => {
  it('rejects unapproved shared setup for a host without hook settings support', () => {
    expect(() => assertLegacyHostSetupApproved(request(), false)).toThrow(
      'This workspace host cannot verify setup approval'
    )
  })

  it('allows explicit setup skip on a legacy host', () => {
    expect(() =>
      assertLegacyHostSetupApproved(request({ setupDecision: 'skip' }), false)
    ).not.toThrow()
  })

  it('allows content-approved setup on a legacy host', () => {
    expect(() =>
      assertLegacyHostSetupApproved(request({ approvedSetupHash: 'approved-content' }), false)
    ).not.toThrow()
  })

  it('preserves capable-host local-only setup behavior', () => {
    expect(() => assertLegacyHostSetupApproved(request(), true)).not.toThrow()
  })
})
