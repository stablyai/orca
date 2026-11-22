import { describe, expect, it } from 'vitest'
import type { GrantView } from '../../../../shared/cloud-bots/cloud-bots-wire'
import { withTeamGrant } from './cloud-bot-team-grants'

const grant = (
  capability: GrantView['capability'],
  principal: GrantView['principal']
): GrantView => ({
  grantId: `cbg_${capability}_${principal.ref}`,
  principal,
  capability,
  grantedByUserId: 'user_admin',
  createdAt: 1
})

const grants = [
  grant('ask', { kind: 'org_role', ref: 'member' }),
  grant('approve', { kind: 'user', ref: 'user_sam' })
]

describe('withTeamGrant', () => {
  it('turns everyone on the team off for one capability and keeps every other grant', () => {
    expect(withTeamGrant(grants, 'ask', false)).toEqual([
      { principal: { kind: 'user', ref: 'user_sam' }, capability: 'approve' }
    ])
  })

  it('turns it on once', () => {
    expect(withTeamGrant(grants, 'inspect', true)).toEqual([
      { principal: { kind: 'org_role', ref: 'member' }, capability: 'ask' },
      { principal: { kind: 'user', ref: 'user_sam' }, capability: 'approve' },
      { principal: { kind: 'org_role', ref: 'member' }, capability: 'inspect' }
    ])
  })

  it('refuses to edit a set holding a grant it can’t send back', () => {
    const newer = grant('unknown', { kind: 'user', ref: 'user_sam' })
    expect(withTeamGrant([...grants, newer], 'ask', false)).toBeNull()
  })
})
