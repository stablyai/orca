import { describe, expect, it } from 'vitest'
import type { ClaudeManagedAccountSummary } from '../../shared/agent-accounts/managed-account-types'
import { formatAccountsBlock } from './account-list-format'

function claudeAccount(
  id: string,
  organization: Pick<ClaudeManagedAccountSummary, 'organizationName' | 'organizationUuid'>
): ClaudeManagedAccountSummary {
  return {
    id,
    email: 'shared@example.test',
    authMethod: 'subscription-oauth',
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: 0,
    ...organization
  }
}

describe('formatAccountsBlock', () => {
  it('names the organization so one email in two organizations reads as two accounts', () => {
    const output = formatAccountsBlock('Claude', {
      accounts: [
        claudeAccount('id-one', { organizationName: 'Acme', organizationUuid: 'org-1111' }),
        claudeAccount('id-two', { organizationName: null, organizationUuid: 'org-2222' }),
        { ...claudeAccount('id-three', {}), needsSignIn: true }
      ],
      activeAccountId: 'id-two'
    })

    expect(output).toBe(
      [
        'Managed Claude accounts (3):',
        '  system  System default',
        '  id-one  shared@example.test  Acme',
        '  id-two  shared@example.test  Organization ···2222 (active)',
        '  id-three  shared@example.test (sign in again in Quibo Settings > AI Provider Accounts)'
      ].join('\n')
    )
  })
})
