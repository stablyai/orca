import type { Store } from '../../persistence/loading-store/store'
import type { BackendBootstrap } from '../../../shared/backend/backend-service-contract'

export const ONBOARDING_SETTLE_LAUNCHES = 2
export const ONBOARDING_SETTLE_MS = 24 * 60 * 60 * 1000

type OnboardingSettlementStore = Pick<Store, 'getOnboarding' | 'getOnboardingProgress' | 'updateUI'>

/** Counts this launch toward settling; runs once per launch, before the renderer reads UI state. */
export function advanceOnboardingSettlement(
  store: OnboardingSettlementStore,
  now = Date.now()
): void {
  const ui = store.getOnboardingProgress()
  if (ui.onboardingSettled !== false) {
    return
  }
  const { closedAt } = store.getOnboarding()
  if (closedAt === null) {
    return
  }
  const rawLaunches = ui.launchesSinceOnboardingClosed
  const currentLaunches =
    typeof rawLaunches === 'number' && Number.isFinite(rawLaunches) && rawLaunches >= 0
      ? Math.floor(rawLaunches)
      : 0
  const launches = Math.min(currentLaunches + 1, ONBOARDING_SETTLE_LAUNCHES)
  const settled = launches >= ONBOARDING_SETTLE_LAUNCHES && now - closedAt >= ONBOARDING_SETTLE_MS
  if (settled) {
    store.updateUI({ onboardingSettled: true, launchesSinceOnboardingClosed: launches })
  } else if (launches !== rawLaunches) {
    store.updateUI({ launchesSinceOnboardingClosed: launches })
  }
}

export async function prepareFirstRunEducationState(
  store: Store,
  {
    isDev,
    isServeMode = false,
    countLaunch = true
  }: { isDev: boolean; isServeMode?: boolean; countLaunch?: boolean }
): Promise<void> {
  if (isDev) {
    const { shouldSuppressDevEducation, suppressDevEducationForStore } =
      await import('./dev-education-suppression')
    if (shouldSuppressDevEducation({ isDev })) {
      suppressDevEducationForStore(store)
    }
  }
  // Serve hosts skip counting; dev serve hosts still suppress education as before.
  if (!isServeMode && countLaunch) {
    advanceOnboardingSettlement(store)
  }
}

export function prepareBackendFirstRunEducation(
  store: Store,
  config: Pick<BackendBootstrap, 'isPackaged' | 'countsDesktopLaunch'>
): Promise<void> {
  return prepareFirstRunEducationState(store, {
    isDev: !config.isPackaged,
    countLaunch: config.countsDesktopLaunch !== false
  })
}
