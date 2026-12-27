import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import {
  useAppStoreFields,
  useAppStoreFieldsWhen,
  useAppStoreKey
} from '@/store/use-app-store-keys'
import {
  isMinimalWorktreeCardStyle,
  isWorktreeCardStyleInSettings,
  selectSavedWorktreeCardStyle
} from '@/store/appearance/worktree-card-style'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  selectOnboardingSettled,
  selectProactiveSurfaceBusy
} from '@/store/onboarding/onboarding-settled-gate'
import { selectRailPageHidesWorkspaceList } from '@/components/app-rail/app-rail-layout'
import type { WorktreeCardsIntroChoice } from '@/store/slices/ui/ui-slice-contract-contextual'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { trackWorktreeCardsIntroAction } from './worktree-card-style-telemetry'
import type { WorktreeCardStyleTilesMode } from './WorktreeCardStyleTiles'

export type WorktreeCardsIntroNoticeState =
  | {
      kind: 'style-upgrade'
      mode: WorktreeCardStyleTilesMode
      choice: WorktreeCardsIntroChoice
    }
  | {
      kind: 'minimal-display'
    }

/**
 * Opens once for:
 * - Existing Classic users (Classic vs Minimal + live card display toggles)
 * - Existing PR focused users (PR focused vs Minimal + live card display toggles)
 * - New Minimal-only users after their first agent run (live card display toggles only; no style choice)
 */
export function useWorktreeCardsIntroNotice(): WorktreeCardsIntroNoticeState | null {
  // Why no hydration check: the flags default to true until persisted values arrive.
  const classicSeen = useAppStoreKey('worktreeCardsIntroNoticeSeen')
  const v2Seen = useAppStoreKey('worktreeCardsV2IntroNoticeSeen')
  const minimalDisplaySeen = useAppStoreKey('worktreeCardsMinimalDisplayIntroSeen')
  const savedStyle = useAppStoreKey('settings', (settings) =>
    settings ? selectSavedWorktreeCardStyle(settings) : null
  )
  const canSwitchCardStyle = useAppStoreKey('settings', (settings) =>
    settings ? isWorktreeCardStyleInSettings(settings) : null
  )
  const hasProjects = useAppStoreFields(
    ['repos', 'folderWorkspaces'],
    (s) => s.repos.length > 0 || selectFolderWorkspaces(s).length > 0
  )
  const hasRanAgent = useAppStoreFields(
    ['agentStatusByPaneKey', 'settings'],
    ({ agentStatusByPaneKey, settings }) =>
      agentStatusByPaneKey.size > 0 ||
      settings?.telemetry?.protectedMilestones?.firstAgentInteractionDay !== undefined
  )
  const onboardingSettled = useAppStoreFields(
    ['persistedUIReady', 'onboardingSettled'],
    selectOnboardingSettled
  )
  const hiddenByRailPage = useAppStoreFields(
    ['settings', 'activeView', 'appRailIntroStage'],
    selectRailPageHidesWorkspaceList
  )
  const railIntroOpen = useAppStoreKey('appRailIntroStage', (stage) => stage != null)
  const proactiveSurfaceBusy = useAppStoreFields(
    ['activeContextualTourId', 'activeModal', 'contextualToursOnboardingVisible'],
    selectProactiveSurfaceBusy
  )
  // Card details only matter once there are several cards to tell apart.
  const hasTwoWorkspaces = useAppStoreFieldsWhen(
    !minimalDisplaySeen &&
      savedStyle === 'v2' &&
      canSwitchCardStyle === false &&
      onboardingSettled &&
      hasRanAgent &&
      !hiddenByRailPage &&
      !proactiveSurfaceBusy,
    ['folderWorkspaces', 'worktreesByRepo'],
    ({ folderWorkspaces, worktreesByRepo }) => {
      let count = folderWorkspaces.length
      if (count >= 2) {
        return true
      }
      for (const repoId in worktreesByRepo) {
        if (!Object.hasOwn(worktreesByRepo, repoId)) {
          continue
        }
        for (const wt of worktreesByRepo[repoId]) {
          if (!wt.isBare) {
            count += 1
            if (count >= 2) {
              return true
            }
          }
        }
      }
      return false
    },
    false
  )
  const choice = useAppStoreKey('worktreeCardsIntroChoice')
  const minimalDisplayOpen = useAppStoreKey('worktreeCardsMinimalDisplayIntroOpen')

  useEffect(() => {
    // Why skip paired web clients: local defaults can land before the host's setting; the desktop window decides.
    if (
      savedStyle === null ||
      canSwitchCardStyle === null ||
      isPairedWebClientWindow() ||
      railIntroOpen ||
      hiddenByRailPage ||
      proactiveSurfaceBusy
    ) {
      return
    }
    const store = useAppStore.getState()
    if (store.appRailIntroStage != null) {
      return
    }
    if (isMinimalWorktreeCardStyle(savedStyle)) {
      if (!store.worktreeCardsIntroNoticeSeen) {
        store.markWorktreeCardsIntroNoticeSeen()
      }
      if (!store.worktreeCardsV2IntroNoticeSeen) {
        store.markWorktreeCardsV2IntroNoticeSeen()
      }
      // Existing profiles already on v2 need nothing; new Minimal-only profiles wait for their first agent run.
      if (canSwitchCardStyle) {
        if (!store.worktreeCardsMinimalDisplayIntroSeen) {
          store.markWorktreeCardsMinimalDisplayIntroSeen()
        }
        return
      }
      if (
        !hasProjects ||
        !hasRanAgent ||
        !onboardingSettled ||
        !hasTwoWorkspaces ||
        store.worktreeCardsMinimalDisplayIntroSeen
      ) {
        return
      }
      store.markWorktreeCardsMinimalDisplayIntroSeen()
      store.setWorktreeCardsMinimalDisplayIntroOpen(true)
      trackWorktreeCardsIntroAction('shown', 'v2', 'v2')
      return
    }
    if (!hasProjects) {
      return
    }
    if (savedStyle === 'classic') {
      if (!store.worktreeCardsV2IntroNoticeSeen) {
        store.markWorktreeCardsV2IntroNoticeSeen()
      }
      if (!store.worktreeCardsMinimalDisplayIntroSeen) {
        store.markWorktreeCardsMinimalDisplayIntroSeen()
      }
      if (store.worktreeCardsIntroNoticeSeen) {
        return
      }
      store.markWorktreeCardsIntroNoticeSeen()
      store.setWorktreeCardsIntroChoice('v2')
      trackWorktreeCardsIntroAction('shown', 'v2', 'classic')
      return
    }
    // savedStyle === 'v1'
    if (!store.worktreeCardsIntroNoticeSeen) {
      store.markWorktreeCardsIntroNoticeSeen()
    }
    if (!store.worktreeCardsMinimalDisplayIntroSeen) {
      store.markWorktreeCardsMinimalDisplayIntroSeen()
    }
    if (store.worktreeCardsV2IntroNoticeSeen) {
      return
    }
    store.markWorktreeCardsV2IntroNoticeSeen()
    store.setWorktreeCardsIntroChoice('v2')
    trackWorktreeCardsIntroAction('shown', 'v2', 'v1')
  }, [
    railIntroOpen,
    classicSeen,
    v2Seen,
    minimalDisplaySeen,
    savedStyle,
    canSwitchCardStyle,
    hasProjects,
    hasRanAgent,
    onboardingSettled,
    hasTwoWorkspaces,
    hiddenByRailPage,
    proactiveSurfaceBusy
  ])

  useEffect(() => {
    // Why: switching to v2 (or another style) in the options menu or Settings while open answers it.
    if (
      choice !== null &&
      (isMinimalWorktreeCardStyle(savedStyle) ||
        (savedStyle === 'classic' && choice === 'v1') ||
        (savedStyle === 'v1' && choice === 'classic'))
    ) {
      useAppStore.getState().setWorktreeCardsIntroChoice(null)
    }
  }, [savedStyle, choice])

  useEffect(() => {
    // Why: moving off Minimal while the display note is open answers it; switching back must not reopen it.
    if (minimalDisplayOpen && savedStyle !== null && (savedStyle !== 'v2' || canSwitchCardStyle)) {
      useAppStore.getState().setWorktreeCardsMinimalDisplayIntroOpen(false)
    }
  }, [minimalDisplayOpen, savedStyle, canSwitchCardStyle])

  if (savedStyle === null || hiddenByRailPage || proactiveSurfaceBusy) {
    return null
  }
  if (isMinimalWorktreeCardStyle(savedStyle)) {
    return minimalDisplayOpen && !canSwitchCardStyle ? { kind: 'minimal-display' } : null
  }
  if (choice === null) {
    return null
  }
  return {
    kind: 'style-upgrade',
    mode: savedStyle === 'v1' ? 'v1-to-v2' : 'classic-to-v2',
    choice
  }
}
