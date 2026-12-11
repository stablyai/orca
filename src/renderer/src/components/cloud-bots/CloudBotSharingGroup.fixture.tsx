import { defineFixture } from '../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { BOT_DETAIL } from './cloud-bots-api-fixtures'
import { CloudBotSharingGroup } from './CloudBotSharingGroup'
import { GrantView, type GetBotResponse } from '../../../../shared/cloud-bots/cloud-bots-wire'
import type { OrcaOrgMembersRoster } from '../../../../shared/orca-org-roster'
import type { OrcaProfileAuthStatus } from '../../../../shared/orca-profiles/orca-profiles'

const ME = 'user_fixture_me'
const BEA = 'user_fixture_bea'
const CAL = 'user_fixture_cal'

let grantSeq = 0
const grant = (kind: 'org_role' | 'user', ref: string, capability: string): GrantView =>
  GrantView.parse({
    grantId: `cbg_${(++grantSeq).toString(16).padStart(24, '0')}`,
    principal: { kind, ref },
    capability,
    grantedByUserId: ME,
    createdAt: 1
  })

const TEAM = [grant('org_role', 'member', 'ask'), grant('org_role', 'member', 'inspect')]
const PEOPLE = [
  grant('org_role', 'admin', 'ask'),
  grant('user', BEA, 'ask'),
  grant('user', BEA, 'inspect'),
  grant('user', CAL, 'ask')
]

// The team roster the Add field suggests from (Settings › Team reads the same one).
const ROSTER: OrcaOrgMembersRoster = {
  members: [
    { userId: ME, email: 'alex@example.com', displayName: 'Alex Rivera', role: 'owner' },
    { userId: BEA, email: 'bea@example.com', displayName: 'Bea Chen', role: 'member' },
    { userId: CAL, email: 'cal@example.com', displayName: 'Cal Ortiz', role: 'member' },
    {
      userId: 'user_fixture_dee',
      email: 'dee@example.com',
      displayName: 'Dee Park',
      role: 'member'
    }
  ],
  pendingInvites: [],
  viewerRole: 'owner',
  canManageMembers: true
}

const AUTH: OrcaProfileAuthStatus = {
  activeProfileId: 'p',
  configured: true,
  state: 'connected',
  persistence: 'encrypted',
  cloud: {
    cloudProfileId: 'c',
    userId: ME,
    email: 'alex@example.com',
    activeOrgId: 'o',
    linkedAt: 0
  },
  organizations: [{ orgId: 'o', name: 'Team', role: 'Owner' }]
}

const store = { orcaProfileAuthStatus: AUTH }

function setup(): void {
  Object.assign(window.api.orcaProfiles, {
    orgMembersList: () => Promise.resolve({ status: 'ok' as const, roster: ROSTER })
  })
}

const group = (bot: GetBotResponse, editable = true) => (
  <ConfirmationDialogProvider>
    <div className="p-4">
      <CloudBotSharingGroup bot={bot} {...(editable ? { onPutGrants: async () => true } : {})} />
    </div>
  </ConfirmationDialogProvider>
)

/** The default: everyone on the team can ask; an admin can turn it off or add people. */
export const everyone = defineFixture({
  width: 560,
  store,
  setup,
  render: () => group({ ...BOT_DETAIL, grants: TEAM })
})

/** Only the people added (and team admins) can ask. */
export const peopleAdded = defineFixture({
  width: 560,
  store,
  setup,
  render: () => group({ ...BOT_DETAIL, grants: PEOPLE })
})

/** A member without configure sees who can use it, without controls. */
export const readOnly = defineFixture({
  width: 560,
  store,
  setup,
  render: () =>
    group({ ...BOT_DETAIL, grants: PEOPLE, me: { capabilities: ['ask', 'inspect'] } }, false)
})
