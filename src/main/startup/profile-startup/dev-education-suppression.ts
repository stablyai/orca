import type { StorePartsPick } from '../../persistence/loading-store/store-parts'
import {
  ONBOARDING_FINAL_STEP,
  ONBOARDING_FLOW_VERSION
} from '../../../shared/onboarding/onboarding-defaults'
import { CONTEXTUAL_TOUR_IDS } from '../../../shared/feature-education/contextual-tours/contextual-tours'
import { FEATURE_INTERACTION_IDS } from '../../../shared/feature-education/interactions/feature-interaction-catalog'
import type { FeatureInteractionState } from '../../../shared/feature-education/interactions/feature-interactions'
import { FEATURE_TIP_SEEN_IDS } from '../../../shared/feature-education/feature-tips'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import type { Store } from '../../persistence/loading-store/store'

export const DEV_SHOW_FIRST_RUN_EDUCATION_ENV = 'ORCA_DEV_SHOW_FIRST_RUN_EDUCATION'

type DevEducationStore = Pick<Store, 'getUI' | 'updateUI'> &
  StorePartsPick<{ preferences: 'getOnboarding' | 'updateOnboarding' }>

export function shouldSuppressDevEducation(args: {
  isDev: boolean
  env?: NodeJS.ProcessEnv
}): boolean {
  const env = args.env ?? process.env
  return (
    args.isDev &&
    env.ORCA_E2E_USER_DATA_DIR === undefined &&
    env[DEV_SHOW_FIRST_RUN_EDUCATION_ENV] !== '1'
  )
}

export function suppressDevEducationForStore(store: DevEducationStore, now = Date.now()): void {
  const onboarding = store.parts.preferences.getOnboarding()
  if (onboarding.closedAt === null) {
    // Default dev profiles skip first-run surfaces; the env override keeps onboarding testable.
    store.parts.preferences.updateOnboarding({
      flowVersion: ONBOARDING_FLOW_VERSION,
      closedAt: now,
      outcome: 'completed',
      lastCompletedStep: ONBOARDING_FINAL_STEP
    })
  }

  const ui = store.getUI()
  const nextFeatureTipsSeenIds = mergeUnique(ui.featureTipsSeenIds, FEATURE_TIP_SEEN_IDS)
  const nextContextualToursSeenIds = mergeUnique(ui.contextualToursSeenIds, CONTEXTUAL_TOUR_IDS)
  const nextFeatureInteractions = fillFeatureInteractions(ui.featureInteractions, now)

  const updates: Partial<PersistedUIState> = {}
  if (!sameArray(ui.featureTipsSeenIds, nextFeatureTipsSeenIds)) {
    updates.featureTipsSeenIds = nextFeatureTipsSeenIds
  }
  if (!sameArray(ui.contextualToursSeenIds, nextContextualToursSeenIds)) {
    updates.contextualToursSeenIds = nextContextualToursSeenIds
  }
  if (ui.onboardingSettled === false) {
    updates.onboardingSettled = true
  }
  if (ui.contextualToursAutoEligible !== false) {
    updates.contextualToursAutoEligible = false
  }
  if (
    Object.keys(nextFeatureInteractions).length !== Object.keys(ui.featureInteractions ?? {}).length
  ) {
    updates.featureInteractions = nextFeatureInteractions
  }

  if (Object.keys(updates).length > 0) {
    store.updateUI(updates)
  }
}

function mergeUnique<const T extends string>(
  current: readonly T[] | undefined,
  additions: readonly T[]
): T[] {
  return [...new Set([...(current ?? []), ...additions])]
}

function fillFeatureInteractions(
  current: FeatureInteractionState | undefined,
  now: number
): FeatureInteractionState {
  const next: FeatureInteractionState = { ...current }
  for (const id of FEATURE_INTERACTION_IDS) {
    next[id] ??= {
      firstInteractedAt: now,
      interactionCount: 1
    }
  }
  return next
}

function sameArray<T>(a: readonly T[] | undefined, b: readonly T[]): boolean {
  return (a ?? []).length === b.length && (a ?? []).every((value, index) => value === b[index])
}
