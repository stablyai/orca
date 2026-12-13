import { describe, expect, it, vi } from 'vitest'

vi.mock('../../platform/external-links/external-link', () => ({ openExternalLink: vi.fn() }))

import { FlowSchema } from './use-host-orca-sign-in'

const failed = { flowId: 'f1', revision: 3, phase: 'failed', error: 'English refusal' }

describe('the host Orca sign-in flow reader', () => {
  it('keeps a coded refusal with its params', () => {
    expect(
      FlowSchema.parse({
        ...failed,
        errorCode: 'orcaAccountOrgPolicyInvalid',
        errorParams: { error: 'bad policy' }
      })
    ).toMatchObject({
      errorCode: 'orcaAccountOrgPolicyInvalid',
      errorParams: { error: 'bad policy' }
    })
  })

  it('keeps the flow and its English when an older host sends no code or a newer one sends a bad shape', () => {
    expect(FlowSchema.parse(failed)).toMatchObject({ error: 'English refusal' })
    const malformed = FlowSchema.parse({ ...failed, errorCode: 7, errorParams: { error: 1 } })
    expect(malformed).toMatchObject({ phase: 'failed', error: 'English refusal' })
    expect(malformed.errorCode).toBeUndefined()
    expect(malformed.errorParams).toBeUndefined()
  })
})
