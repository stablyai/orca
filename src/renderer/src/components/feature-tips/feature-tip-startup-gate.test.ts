import { expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { getDefaultOnboardingState } from '../../../../shared/onboarding/onboarding-defaults'
import { getFeatureTipsAppOpenDecision } from './feature-tip-startup-gate'

function decide(overrides: { onboardingSettled: boolean; contextualTourActive: boolean }) {
  return getFeatureTipsAppOpenDecision({
    activeModal: 'none',
    cliInstalled: false,
    hasBot: true,
    featureTipsSeenIds: [],
    featureInteractions: {},
    chatUiLaunchTipVariant: 'none',
    onboarding: { ...getDefaultOnboardingState(), closedAt: 1, outcome: 'completed' },
    persistedUIReady: true,
    promptedThisSession: false,
    settings: getDefaultSettings('/home'),
    suppressedByOnboardingThisSession: false,
    webClient: false,
    ...overrides
  })
}

it('waits for onboarding to settle and for any contextual tour to end', () => {
  expect(decide({ onboardingSettled: false, contextualTourActive: false })).toEqual({
    kind: 'skip'
  })
  expect(decide({ onboardingSettled: true, contextualTourActive: true })).toEqual({ kind: 'skip' })
  expect(decide({ onboardingSettled: true, contextualTourActive: false })).toEqual({
    kind: 'open',
    tipId: 'agent-session-search'
  })
})
