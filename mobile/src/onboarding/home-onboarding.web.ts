import type { MobileOnboardingStep } from './mobile-onboarding-plan'

/** Onboarding asks for the phone's permissions and keeps its own record, so the app opens it over a page's Home. */
export function loadHomeOnboardingSteps(): Promise<MobileOnboardingStep[]> {
  return Promise.resolve([])
}
