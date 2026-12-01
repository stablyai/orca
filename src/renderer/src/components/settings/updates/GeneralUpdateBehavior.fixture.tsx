import type { ComponentFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { OrcaProfileAuthStatus } from '../../../../../shared/orca-profiles/orca-profiles'
import type { OrcaCloudTeamPolicy } from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import { about, narrow } from './general-update-settings-fixture-kit'

/** Made-up team sign-in whose policy governs updates. */
function teamAuth(policy: Partial<OrcaCloudTeamPolicy>): OrcaProfileAuthStatus {
  return {
    activeProfileId: 'fixture-profile',
    configured: true,
    state: 'connected',
    persistence: 'memory-only',
    cloud: {
      cloudProfileId: 'fixture-cloud',
      userId: 'fixture-user',
      email: 'dev@example.com',
      linkedAt: 0
    },
    capabilities: {
      flags: { team_settings: true },
      refreshedAt: 0,
      teamPolicy: { orgIds: ['org-fixture'], ...policy }
    }
  }
}

function withStore(
  fixture: ComponentFixture,
  store: NonNullable<ComponentFixture['store']>
): ComponentFixture {
  return { ...fixture, store: { ...fixture.store, ...store } }
}

/** Background checks off: the delay has nothing to hold back, so it hides. */
export const modeOff = withStore(about({ state: 'idle' }), {
  settings: {
    ...getDefaultSettings('/home/fixture'),
    automaticUpdateMode: 'off',
    automaticUpdates: false
  }
})
export const modeOffNarrow = narrow(modeOff)

/** The team turned updates off: no mode to pick, no delay, and Check is disabled. */
export const teamDisabled = withStore(about({ state: 'idle' }), {
  orcaProfileAuthStatus: teamAuth({ disableUpdates: true })
})
export const teamDisabledNarrow = narrow(teamDisabled)

/** The team requires updates: the mode is fixed and the delay stays. */
export const teamRequired = withStore(about({ state: 'not-available' }), {
  orcaProfileAuthStatus: teamAuth({ forceUpdates: true })
})
export const teamRequiredNarrow = narrow(teamRequired)
