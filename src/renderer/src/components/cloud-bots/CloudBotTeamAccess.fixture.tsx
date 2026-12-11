import { defineFixture } from '../../component-fixtures/component-fixture'
import { GetBotResponse, type GrantView } from '../../../../shared/cloud-bots/cloud-bots-wire'
import {
  GRANT,
  ROUTE,
  T0,
  USER_A,
  route
} from '../../../../shared/cloud-bots/cloud-bots-wire-fixture-samples'
import { CloudBotTeamAccess } from './CloudBotTeamAccess'
import { BOT_DETAIL } from './cloud-bots-api-fixtures'

const grant = (
  n: number,
  capability: GrantView['capability'],
  principal: GrantView['principal'],
  name?: string
) => ({
  grantId: `${GRANT.slice(0, -2)}${String(n).padStart(2, '0')}`,
  principal,
  capability,
  grantedByUserId: USER_A,
  createdAt: T0,
  ...(name ? { name } : {})
})

const TEAM_BOT = GetBotResponse.parse({
  ...BOT_DETAIL,
  policy: { ...BOT_DETAIL.policy, checkCommand: 'pnpm test --filter payments' },
  grants: [
    grant(1, 'ask', { kind: 'org_role', ref: 'member' }),
    grant(2, 'inspect', { kind: 'org_role', ref: 'member' }),
    grant(3, 'configure', { kind: 'user', ref: 'user_dana' }, 'Dana Ortiz'),
    grant(4, 'approve', { kind: 'user', ref: 'user_sam' }, 'Sam Lee'),
    grant(5, 'merge', { kind: 'user', ref: 'user_sam' }, 'Sam Lee')
  ],
  routes: [
    route,
    {
      ...route,
      routeId: `${ROUTE.slice(0, -1)}9`,
      source: 'linear',
      scope: { source: 'linear', organizationId: 'org_1', teamKeys: ['PAY'] },
      eventPolicy: { assigned: 'react', mention: 'react', comment: 'context' },
      conversationMode: 'single',
      state: 'disabled'
    }
  ],
  effective: {
    botRunsOn: 'orca_cloud',
    workersRunOn: 'orca_cloud',
    reach: [{ source: 'slack', label: '#payments-bots' }],
    // As the server's evaluator lists them (C1 `effective.holders`).
    holders: {
      ask: [{ kind: 'org_role', ref: 'member', implicit: false }],
      inspect: [{ kind: 'org_role', ref: 'member', implicit: false }],
      configure: [
        { kind: 'user', userId: 'user_dana', implicit: false },
        { kind: 'org_role', ref: 'admin', implicit: true, via: 'role' }
      ],
      operate: [
        { kind: 'user', userId: 'user_dana', implicit: true, via: 'configure' },
        { kind: 'org_role', ref: 'admin', implicit: true, via: 'configure' },
        { kind: 'requester', implicit: true, via: 'run' }
      ],
      approve: [
        { kind: 'user', userId: 'user_sam', implicit: false },
        { kind: 'org_role', ref: 'admin', implicit: true, via: 'role' }
      ],
      merge: [
        { kind: 'user', userId: 'user_sam', implicit: false },
        { kind: 'user', userId: 'user_dana', implicit: true, via: 'configure' }
      ]
    }
  },
  me: { capabilities: ['ask', 'inspect'] }
})

export const teamBot = defineFixture({
  width: 560,
  render: () => (
    <div className="p-4">
      <CloudBotTeamAccess bot={TEAM_BOT} />
    </div>
  )
})

export const newBot = defineFixture({
  width: 560,
  render: () => (
    <div className="p-4">
      <CloudBotTeamAccess bot={BOT_DETAIL} />
    </div>
  )
})
