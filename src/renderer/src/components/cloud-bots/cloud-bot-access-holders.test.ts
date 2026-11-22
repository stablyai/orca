import { describe, expect, it } from 'vitest'
import type { GetBotResponse, GrantView } from '../../../../shared/cloud-bots/cloud-bots-wire'
import { cloudBotHolders } from './cloud-bot-access-holders'

const grant = (
  capability: GrantView['capability'],
  principal: GrantView['principal'],
  name?: string
): GrantView => ({
  grantId: `cbg_${capability}_${principal.ref}`,
  principal,
  capability,
  grantedByUserId: 'user_admin',
  createdAt: 1,
  ...(name ? { name } : {})
})

const effective = (
  holders?: GetBotResponse['effective']['holders']
): GetBotResponse['effective'] => ({
  botRunsOn: 'orca_cloud',
  workersRunOn: 'orca_cloud',
  reach: [],
  ...(holders === undefined ? {} : { holders })
})

describe('cloudBotHolders', () => {
  it('shows the server’s holders, explicit and implied, with names from the grants', () => {
    const holders = cloudBotHolders({
      grants: [grant('approve', { kind: 'user', ref: 'user_sam' }, 'Sam')],
      effective: effective({
        approve: [
          { kind: 'user', userId: 'user_sam', implicit: false },
          { kind: 'org_role', ref: 'admin', implicit: true, via: 'role' }
        ],
        operate: [
          { kind: 'user', userId: 'user_dana', implicit: true, via: 'configure' },
          { kind: 'requester', implicit: true, via: 'run' }
        ],
        ask: [
          { kind: 'user', userId: 'user_sam', implicit: false },
          { kind: 'org_role', ref: 'member', implicit: false }
        ]
      })
    })
    expect(holders.approve).toEqual({
      explicit: [{ kind: 'user', userId: 'user_sam', name: 'Sam' }],
      implicit: [{ kind: 'admins' }]
    })
    expect(holders.operate).toEqual({
      explicit: [],
      implicit: [{ kind: 'user', userId: 'user_dana', name: null }, { kind: 'requester' }]
    })
    expect(holders.ask).toEqual({ explicit: [{ kind: 'team' }], implicit: [] })
    expect(holders.merge).toEqual({ explicit: [], implicit: [] })
  })

  it('shows only the explicit grants when the server sends no holders', () => {
    const holders = cloudBotHolders({
      grants: [grant('configure', { kind: 'user', ref: 'user_dana' }, 'Dana')],
      effective: effective()
    })
    expect(holders.configure).toEqual({
      explicit: [{ kind: 'user', userId: 'user_dana', name: 'Dana' }],
      implicit: []
    })
    expect(holders.operate).toEqual({ explicit: [], implicit: [] })
  })
})
