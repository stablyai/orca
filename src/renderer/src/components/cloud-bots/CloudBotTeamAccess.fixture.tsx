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
import { CloudBotWhoCanGroup } from './CloudBotWhoCanGroup'
import { CloudBotShareCopyGroup } from './CloudBotShareCopyGroup'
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

/** Someone who can change settings: everyone-on-the-team switches for asking and seeing runs. */
export const adminWhoCan = defineFixture({
  width: 560,
  render: () => (
    <div className="p-4">
      <CloudBotWhoCanGroup
        bot={{ ...TEAM_BOT, me: { capabilities: ['ask', 'inspect', 'configure'] } }}
        onPutGrants={() => {}}
      />
    </div>
  )
})

export const shareCopy = defineFixture({
  width: 560,
  render: () => (
    <div className="p-4">
      <CloudBotShareCopyGroup bot={TEAM_BOT} />
    </div>
  )
})

/** Share a copy, opened: the instructions to read and edit before they leave. */
export const shareCopyReview = defineFixture({
  width: 640,
  render: () => (
    <div className="p-4">
      <CloudBotShareCopyGroup bot={TEAM_BOT} />
    </div>
  ),
  interact: async (frame) => {
    const open = [...frame.querySelectorAll('button')].find(
      (button) => button.textContent === 'Share a copy…'
    )
    open?.click()
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
})
