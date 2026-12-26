import { useEffect, useMemo, useRef } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  FEATURE_WALL_SETUP_STEPS,
  type FeatureWallSetupStepId
} from '../../../../shared/feature-education/explore/feature-wall-setup-steps'
import type { FeatureWallSetupProgress } from '../feature-wall/setup/feature-wall-setup-progress'
import { appStoreActions } from '@/store/actions'

export function useSetupGuideBrowserMilestoneProgress(
  rawProgress: FeatureWallSetupProgress,
  preBrowserSetupComplete: boolean | undefined,
  verification: { contextKey: string; retryAt: number | undefined } | undefined
): FeatureWallSetupProgress {
  const setupGuideSidebarDismissed = useAppStoreKey('setupGuideSidebarDismissed')
  const browserMilestoneMigrated = useAppStoreKey('setupGuideBrowserMilestoneMigrated')
  const browserMilestoneLegacyComplete = useAppStoreKey('setupGuideBrowserMilestoneLegacyComplete')
  const markBrowserMilestoneMigrated = appStoreActions.markSetupGuideBrowserMilestoneMigrated
  const pendingLegacyComplete =
    !browserMilestoneMigrated && rawProgress.ready
      ? shouldMarkBrowserMilestoneLegacyComplete({
          preBrowserSetupComplete,
          setupGuideSidebarDismissed
        })
      : false
  const effectiveLegacyComplete = browserMilestoneLegacyComplete || pendingLegacyComplete === true

  // A forced check temporarily clears readiness. Keep the attempt across that
  // transition so another provisional response cannot start a refresh loop.
  const attemptedContext = useRef<string | null>(null)
  const contextKey = verification?.contextKey
  const retryAt = verification?.retryAt
  useEffect(() => {
    if (contextKey === undefined) {
      attemptedContext.current = null
      return
    }
    if (pendingLegacyComplete !== undefined) {
      return
    }
    const verify = (): void => {
      attemptedContext.current = contextKey
      void appStoreActions.refreshPreflightStatus({
        force: true,
        retryUnconfirmedGhFor: contextKey
      })
    }
    if (retryAt !== undefined && retryAt > Date.now()) {
      const timer = setTimeout(verify, retryAt - Date.now())
      return () => clearTimeout(timer)
    }
    if (attemptedContext.current !== contextKey) {
      verify()
    }
    // The user can unlock Keychain outside Orca without closing the guide.
    window.addEventListener('focus', verify)
    return () => window.removeEventListener('focus', verify)
  }, [contextKey, pendingLegacyComplete, retryAt])

  useEffect(() => {
    if (browserMilestoneMigrated || !rawProgress.ready || pendingLegacyComplete === undefined) {
      return
    }
    markBrowserMilestoneMigrated(pendingLegacyComplete)
  }, [
    browserMilestoneMigrated,
    markBrowserMilestoneMigrated,
    pendingLegacyComplete,
    rawProgress.ready
  ])

  return useMemo(
    () => getSetupGuideBrowserMilestoneAwareProgress(rawProgress, effectiveLegacyComplete),
    [effectiveLegacyComplete, rawProgress]
  )
}

export function shouldMarkBrowserMilestoneLegacyComplete(input: {
  preBrowserSetupComplete: boolean | undefined
  setupGuideSidebarDismissed: boolean
}): boolean | undefined {
  return input.setupGuideSidebarDismissed || input.preBrowserSetupComplete
}

export function getSetupGuideBrowserMilestoneAwareProgress(
  progress: FeatureWallSetupProgress,
  browserMilestoneLegacyComplete: boolean
): FeatureWallSetupProgress {
  if (!browserMilestoneLegacyComplete) {
    return progress
  }
  const stepDone = Object.fromEntries(
    FEATURE_WALL_SETUP_STEPS.map((step) => [step.id, true])
  ) as Record<FeatureWallSetupStepId, boolean>
  // Preserve the checklist contract for profiles that completed or dismissed it before the browser milestone.
  return {
    ...progress,
    stepDone,
    coreDoneCount: FEATURE_WALL_SETUP_STEPS.length,
    coreTotal: FEATURE_WALL_SETUP_STEPS.length
  }
}
