import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { PERF_NOTICE_IDS } from '../../../../shared/perf-notices/perf-notice-settings'
import { sidebarPreviewActive } from '../../../../shared/settings/sidebar-sections-intro'
import { shouldUseQuiboShell } from './quibo-shell-mode'

const HELD_KEYS = [
  'activeContextualTourId',
  'appRailIntroStage',
  'chatUiLaunchTipVariant',
  'settings',
  'worktreeCardsIntroChoice',
  'worktreeCardsMinimalDisplayIntroOpen'
] as const

// Tours that someone starts from the setup guide are help they asked for.
const REQUESTED_TOUR_SOURCE = 'setup_guide'

let installed = false

/** In memory only, so what the user chose under Notifications stays as saved. */
function holdPerfNotices(): void {
  const { settings } = useAppStore.getState()
  if (settings && PERF_NOTICE_IDS.some((id) => !settings.perfNoticesOff?.includes(id))) {
    useAppStore.setState({
      settings: {
        ...settings,
        perfNoticesOff: [...new Set([...(settings.perfNoticesOff ?? []), ...PERF_NOTICE_IDS])]
      }
    })
  }
}

function closeOrcaAnnouncements(): void {
  const state = useAppStore.getState()
  // Orca's startup gate opens no tip and no rail card until this has an answer.
  if (state.chatUiLaunchTipVariant !== null) {
    useAppStore.setState({ chatUiLaunchTipVariant: null })
  }
  if (state.appRailIntroStage === 'intro') {
    useAppStore.setState({ appRailIntroStage: null })
  }
  if (state.worktreeCardsIntroChoice !== null) {
    state.setWorktreeCardsIntroChoice(null)
  }
  if (state.worktreeCardsMinimalDisplayIntroOpen) {
    state.setWorktreeCardsMinimalDisplayIntroOpen(false)
  }
  if (
    state.activeContextualTourId !== null &&
    !state.activeContextualTourSource?.startsWith(REQUESTED_TOUR_SOURCE)
  ) {
    state.dismissContextualTour(state.activeContextualTourId)
  }
  holdPerfNotices()
  const { settings } = useAppStore.getState()
  const intro = settings?.sidebarSectionsIntro
  if (settings && (intro === 'ready' || sidebarPreviewActive(intro))) {
    // Hidden here at once; the saved answer keeps the sections as they are now.
    useAppStore.setState({ settings: { ...settings, sidebarSectionsIntro: 'dismissed' } })
    void state.updateSettings({ sidebarSectionsIntro: 'dismissed' })
  }
}

/** Keeps Orca's own tips, tours and intro cards closed: only Quibo's notes may show. */
export function installOrcaAnnouncementsHold(): void {
  if (installed || !shouldUseQuiboShell(false)) {
    return
  }
  installed = true
  subscribeAppStoreKeys(HELD_KEYS, closeOrcaAnnouncements)
  closeOrcaAnnouncements()
}
