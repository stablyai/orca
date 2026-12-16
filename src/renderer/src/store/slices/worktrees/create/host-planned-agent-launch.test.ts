import { describe, expect, it } from 'vitest'
import type { WorktreeCreateRequest } from './worktree-create-payload'
import { assertLegacyHostSetupApproved } from './host-planned-agent-launch'

function request(
  overrides: Partial<
    Pick<
      WorktreeCreateRequest,
      'setupDecision' | 'options' | 'approvedSetupHash' | 'approvedSetupHashes'
    >
  > = {}
): Pick<
  WorktreeCreateRequest,
  'setupDecision' | 'options' | 'approvedSetupHash' | 'approvedSetupHashes'
> {
  return {
    setupDecision: 'inherit',
    ...overrides
  }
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
      assertLegacyHostSetupApproved(
        request({ options: { approvedSetupHash: 'approved-content' } }),
        false
      )
    ).not.toThrow()
  })

  it('does not mistake top-level approval fields for payload approvals', () => {
    expect(() =>
      assertLegacyHostSetupApproved({ ...request(), approvedSetupHash: 'not-in-payload' }, false)
    ).toThrow('This workspace host cannot verify setup approval')
  })

  it('preserves capable-host local-only setup behavior', () => {
    expect(() => assertLegacyHostSetupApproved(request(), true)).not.toThrow()
  })
})
