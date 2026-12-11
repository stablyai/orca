import { describe, expect, it } from 'vitest'
import {
  AUTOMATIC_ACCOUNT_SWITCHING_CARD_SEEN_ID,
  FEATURE_TIP_SEEN_IDS,
  normalizeFeatureTipIds,
  type FeatureTipSeenId
} from '../../../../shared/feature-education/feature-tips'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../../shared/agent-accounts/managed-account-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { getDefaultOnboardingState } from '../../../../shared/onboarding/onboarding-defaults'
import { getFeatureTipsAppOpenDecision } from './feature-tip-startup-gate'

const claude = (id: string): ClaudeManagedAccount => ({
  id,
  email: `${id}@example.com`,
  managedAuthPath: `/accounts/${id}`,
  authMethod: 'subscription-oauth',
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1
})
const codex = (id: string): CodexManagedAccount => ({
  id,
  email: `${id}@example.com`,
  managedHomePath: `/accounts/${id}`,
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1
})
const ALL_TIPS_SEEN = FEATURE_TIP_SEEN_IDS.filter(
  (id) => id !== AUTOMATIC_ACCOUNT_SWITCHING_CARD_SEEN_ID
)

function decide(
  settings: Partial<GlobalSettings>,
  overrides: {
    seen?: readonly FeatureTipSeenId[]
    onboardingClosedAt?: number | null
    activeModal?: string
  } = {}
) {
  return getFeatureTipsAppOpenDecision({
    activeModal: overrides.activeModal ?? 'none',
    cliInstalled: true,
    hasBot: true,
    featureTipsSeenIds: overrides.seen ?? ALL_TIPS_SEEN,
    featureInteractions: {},
    chatUiLaunchTipVariant: 'none',
    onboarding: {
      ...getDefaultOnboardingState(),
      closedAt: overrides.onboardingClosedAt === undefined ? 1 : overrides.onboardingClosedAt
    },
    persistedUIReady: true,
    promptedThisSession: false,
    settings: createGlobalSettingsFixture(settings),
    suppressedByOnboardingThisSession: false,
    webClient: false
  })
}

const card = { kind: 'open-automatic-account-switching-card' }
const twoClaude = { claudeManagedAccounts: [claude('a'), claude('b')] }

describe('automatic account switching card gate', () => {
  it('opens only for 2+ saved accounts of one agent with switching off', () => {
    expect(decide(twoClaude)).toEqual(card)
    expect(decide({ codexManagedAccounts: [codex('a'), codex('b')] })).toEqual(card)
    expect(
      decide({
        claudeManagedAccounts: [claude('a')],
        codexManagedAccounts: [codex('b')]
      })
    ).toEqual({ kind: 'skip' })
    expect(decide({ ...twoClaude, automaticAccountSwitching: true })).toEqual({ kind: 'skip' })
  })

  it('waits behind onboarding, open dialogs and pending feature tips', () => {
    expect(decide(twoClaude, { onboardingClosedAt: null })).toEqual({
      kind: 'suppress-for-onboarding'
    })
    expect(decide(twoClaude, { activeModal: 'feature-tips' })).toEqual({ kind: 'skip' })
    expect(decide(twoClaude, { seen: [] }).kind).toBe('open')
  })

  it('stays gone once its persisted seen id survives a reload', () => {
    const persisted = normalizeFeatureTipIds([
      ...ALL_TIPS_SEEN,
      AUTOMATIC_ACCOUNT_SWITCHING_CARD_SEEN_ID
    ])
    expect(decide(twoClaude, { seen: persisted })).toEqual({ kind: 'skip' })
  })
})
