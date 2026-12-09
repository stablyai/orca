import type { ComponentFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { OrcaProfileAuthStatus } from '../../../../../shared/orca-profiles/orca-profiles'
import type { OrcaCloudTeamPolicy } from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import { CARD_520_FRAME, NEXT, about, narrow } from './general-update-settings-test-fixtures'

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

const DAY_MS = 24 * 60 * 60 * 1000

/** A release held before the team turned updates off: Skip delay and Check stay visible but off. */
export const teamDisabledHeld = withStore(
  about({
    state: 'not-available',
    delayedUpdate: {
      version: NEXT,
      releasedAt: new Date(Date.now() - 2 * DAY_MS).toISOString(),
      availableAt: new Date(Date.now() + 5 * DAY_MS).toISOString(),
      delayDays: 7
    }
  }),
  { orcaProfileAuthStatus: teamAuth({ disableUpdates: true }) }
)
export const teamDisabledHeldNarrow = narrow(teamDisabledHeld)

/** The team requires updates: the mode is fixed and the delay stays. */
export const teamRequired = withStore(about({ state: 'not-available' }), {
  orcaProfileAuthStatus: teamAuth({ forceUpdates: true })
})
export const teamRequiredNarrow = narrow(teamRequired)

async function revealChannel(frame: HTMLElement): Promise<void> {
  frame
    .querySelector('[data-settings-group-heading]')
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true, altKey: true }))
  await new Promise((resolve) => setTimeout(resolve, 120))
}

/** Machine policy sets channel and delay: revealed advanced channel picker locks under organization. */
export const channelLockedOrganization = withStore(
  about({ state: 'not-available' }, { width: CARD_520_FRAME, interact: revealChannel }),
  {
    orcaProfileAuthStatus: {
      activeProfileId: 'fixture-profile',
      configured: false,
      state: 'local',
      persistence: 'none',
      managedUpdatePolicy: { updateChannel: 'stable', updateDelayDays: 14 }
    }
  }
)

/** Team policy sets a 60-day delay with no channel override: revealed channel picker locks under team. */
export const channelLockedTeam = withStore(
  about({ state: 'not-available' }, { width: CARD_520_FRAME, interact: revealChannel }),
  { orcaProfileAuthStatus: teamAuth({ updateDelayDays: 60 }) }
)
