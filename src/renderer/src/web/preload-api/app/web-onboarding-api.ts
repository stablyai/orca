import type { PreloadApi } from '../../../../../preload/api-types'
import {
  ONBOARDING_FLOW_VERSION,
  getDefaultOnboardingState
} from '../../../../../shared/onboarding/onboarding-defaults'
import type { OnboardingState } from '../../../../../shared/onboarding/onboarding-state-types'
import { ONBOARDING_STORAGE_KEY, readJson, writeJson } from '../web-storage'

export function getStoredOnboarding(): OnboardingState {
  const storedRaw = window.localStorage.getItem(ONBOARDING_STORAGE_KEY)
  if (storedRaw) {
    const stored = readJson(ONBOARDING_STORAGE_KEY, getDefaultOnboardingState())
    // Not saved: a read must not replace how the last run ended.
    return stored.checklist.dismissed ? stored : closeWebOnboarding(stored)
  }
  const closed = closeWebOnboarding(getDefaultOnboardingState())
  // Why: paired clients already have an Orca server; skip desktop first-run onboarding that would probe browser-local tools.
  writeJson(ONBOARDING_STORAGE_KEY, closed)
  return closed
}

export function closeWebOnboarding(base: OnboardingState): OnboardingState {
  return {
    ...base,
    flowVersion: ONBOARDING_FLOW_VERSION,
    closedAt: Date.now(),
    outcome: 'dismissed',
    checklist: {
      ...base.checklist,
      dismissed: true
    }
  }
}

export function createWebOnboardingApi(): Partial<PreloadApi> {
  // Not stored: tabs share storage, so one tab's close would end another tab's flow.
  let openRun: OnboardingState | null = null
  return {
    onboarding: {
      get: () => Promise.resolve(getStoredOnboarding()),
      update: async (updates) => {
        const raw = readJson(
          ONBOARDING_STORAGE_KEY,
          closeWebOnboarding(getDefaultOnboardingState())
        )
        // Only an open record from an older build is closed here; a real ending stays as saved.
        const stored = raw.closedAt === null ? closeWebOnboarding(raw) : raw
        const { dismissed } = stored.checklist
        const next: OnboardingState = {
          ...stored,
          ...openRun,
          ...updates,
          flowVersion: ONBOARDING_FLOW_VERSION,
          checklist: {
            ...stored.checklist,
            dismissed: openRun ? false : dismissed,
            ...updates.checklist
          }
        }
        const open = next.closedAt === null
        writeJson(
          ONBOARDING_STORAGE_KEY,
          open ? { ...stored, checklist: { ...next.checklist, dismissed } } : next
        )
        openRun = open ? next : null
        return next
      },
      // Why: the browser client has no profile from before Chat UI left Experimental.
      getChatUiLaunchTipVariant: () => Promise.resolve('none')
    }
  }
}
