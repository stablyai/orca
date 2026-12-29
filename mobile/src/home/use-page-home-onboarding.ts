import { useCallback, useRef } from 'react'
import { useFocusEffect, useRouter } from 'expo-router'
import { loadHostCatalog } from '../host-catalog/host-store'
import {
  loadMobileOnboardingSteps,
  mobileOnboardingDestination
} from '../onboarding/mobile-onboarding-plan'

/** Opens onboarding over a page's Home, once per launch and only with a computer paired, as the built-in Home does. */
export function usePageHomeOnboarding(): void {
  const router = useRouter()
  const checked = useRef(false)
  useFocusEffect(
    useCallback(() => {
      let stale = false
      void (async () => {
        const paired = checked.current ? [] : await loadHostCatalog().catch(() => [])
        if (stale || paired.length === 0) {
          return
        }
        checked.current = true
        const steps = await loadMobileOnboardingSteps()
        if (!stale && steps.length > 0) {
          router.push(mobileOnboardingDestination(steps))
        }
      })()
      return () => {
        stale = true
      }
    }, [router])
  )
}
