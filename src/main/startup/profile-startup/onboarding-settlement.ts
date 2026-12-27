import type { StorePartsPick } from '../../persistence/loading-store/store-parts'
import type { Store } from '../../persistence/loading-store/store'
import type { BackendBootstrap } from '../../../shared/backend/backend-service-contract'

export const ONBOARDING_SETTLE_LAUNCHES = 2
export const ONBOARDING_SETTLE_MS = 24 * 60 * 60 * 1000

type OnboardingSettlementStore = Pick<Store, 'updateUI'> &
  StorePartsPick<{ preferences: 'getOnboarding' | 'getOnboardingProgress' }>

/** Counts this launch toward settling; runs once per launch, before the renderer reads UI state. */
export function advanceOnboardingSettlement(
  store: OnboardingSettlementStore,
  now = Date.now(),
  desktopLaunchId?: string
): void {
  const ui = store.parts.preferences.getOnboardingProgress()
  if (
    ui.onboardingSettled !== false ||
    (desktopLaunchId && ui.onboardingLastLaunchId === desktopLaunchId)
  ) {
    return
  }
  const marker = desktopLaunchId ? { onboardingLastLaunchId: desktopLaunchId } : {}
  const { closedAt } = store.parts.preferences.getOnboarding()
  if (closedAt === null) {
    // A restart after the wizard closes still belongs to this launch.
    if (desktopLaunchId) {
      store.updateUI(marker)
    }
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
    store.updateUI({ ...marker, onboardingSettled: true, launchesSinceOnboardingClosed: launches })
  } else if (desktopLaunchId || launches !== rawLaunches) {
    store.updateUI({ ...marker, launchesSinceOnboardingClosed: launches })
  }
}

export async function prepareFirstRunEducationState(
  store: Store,
  {
    isDev,
    isServeMode = false,
    desktopLaunchId
  }: { isDev: boolean; isServeMode?: boolean; desktopLaunchId?: string }
): Promise<void> {
  if (isDev) {
    const { shouldSuppressDevEducation, suppressDevEducationForStore } =
      await import('./dev-education-suppression')
    if (shouldSuppressDevEducation({ isDev })) {
      suppressDevEducationForStore(store)
    }
  }
  // Serve hosts skip counting; dev serve hosts still suppress education as before.
  if (!isServeMode) {
    advanceOnboardingSettlement(store, Date.now(), desktopLaunchId)
  }
}

export function prepareBackendFirstRunEducation(
  store: Store,
  config: Pick<BackendBootstrap, 'isPackaged' | 'desktopLaunchId'>
): Promise<void> {
  return prepareFirstRunEducationState(store, {
    isDev: !config.isPackaged,
    desktopLaunchId: config.desktopLaunchId
  })
}
