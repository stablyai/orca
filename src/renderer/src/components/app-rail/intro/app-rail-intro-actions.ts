import { toast } from 'sonner'
import { track } from '@/diagnostics/telemetry/telemetry'
import { translate } from '@/i18n/i18n'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { waitForAppRailSettingsWrites } from '@/store/slices/ui/app-rail-preview-preferences'
import {
  getHistoryEntryKey,
  isViewEntry,
  MAX_WORKSPACE_HISTORY
} from '@/store/slices/ui/workspace-navigation-history'
import type { AppRailPreview } from '@/store/slices/ui/ui-slice-contract-contextual'
import { readActivityInboxAttention } from '@/components/activity/inbox/use-activity-inbox-dot'
import { requestContextualTourWhenReady } from '@/components/contextual-tours/request-contextual-tour-when-ready'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { isFirstShowing } from '@/lib/notifications/corner-card-turns'
import { appRailWidthBucket } from '../app-rail-telemetry'
import { navigateFromRail, returnToTerminalView } from '../app-rail-navigation'
import { APP_RAIL_TOUR_ID } from './app-rail-intro-tour'

type IntroProps = EventProps<'app_rail_intro_action'>

function previewDurationBucket(): IntroProps['preview_duration_bucket'] {
  const preview = useAppStore.getState().appRailPreview
  if (!preview) {
    return undefined
  }
  const seconds = (Date.now() - preview.startedAt) / 1000
  if (seconds < 10) {
    return 'lt_10s'
  }
  if (seconds < 30) {
    return '10s_30s'
  }
  return seconds < 120 ? '30s_2m' : 'gte_2m'
}

function trackIntro(action: IntroProps['action'], withDuration = false): void {
  const duration = withDuration ? previewDurationBucket() : undefined
  track('app_rail_intro_action', {
    action,
    had_unread_activity: readActivityInboxAttention(useAppStore.getState()),
    ...(duration ? { preview_duration_bucket: duration } : {}),
    window_width_bucket: appRailWidthBucket(window.innerWidth)
  })
}

function endIntro(): void {
  const state = useAppStore.getState()
  if (state.activeContextualTourId === APP_RAIL_TOUR_ID) {
    appStoreActions.dismissContextualTour(APP_RAIL_TOUR_ID)
  }
  appStoreActions.setAppRailIntroStage(null)
}

function openAppRailSettings(action: IntroProps['action']): void {
  trackIntro(action)
  appStoreActions.openSettingsTarget({
    pane: 'appearance',
    repoId: null,
    sectionId: 'experimental-app-rail'
  })
  appStoreActions.openSettingsPage()
}

/** Other one-time surfaces wait on this stage, so it is set only while the card has its turn. */
export function setAppRailIntroShowing(showing: boolean): void {
  const stage = useAppStore.getState().appRailIntroStage
  if (showing && stage === null) {
    appStoreActions.setAppRailIntroStage('intro')
  } else if (!showing && stage === 'intro') {
    appStoreActions.setAppRailIntroStage(null)
  }
}

export function recordAppRailIntroShown(): void {
  if (isFirstShowing('app-rail-intro')) {
    trackIntro('shown')
  }
}

/** Seen once answered, so a card that stepped aside or was never looked at comes back. */
function markIntroAnswered(): void {
  void appStoreActions.markAppRailIntroSeen().catch(console.error)
}

/** Turns the rail and its inbox on for this window only, opens the inbox and starts the tour. */
export function previewAppRail(): void {
  navigateFromRail(() => {
    const state = useAppStore.getState()
    if (state.appRailIntroStage !== 'intro' || state.settings?.experimentalAppRail) {
      return
    }
    markIntroAnswered()
    appStoreActions.setAppRailIntroStage('preview')
    trackIntro('previewed')
    returnToTerminalView({ getState: useAppStore.getState, setState: useAppStore.setState })
    // Its tour points at the rail and the tabs, which wait while a start page is up.
    appStoreActions.leaveStartPage()
    appStoreActions.setSidebarBody('agents')
    appStoreActions.setSidebarOpen(true)
    requestContextualTourWhenReady({
      id: APP_RAIL_TOUR_ID,
      source: 'app_rail_intro',
      waitForActiveTourToClear: true,
      shouldContinue: () => useAppStore.getState().appRailIntroStage === 'preview'
    })
  })
}

function railAndInboxEnabled(): boolean {
  const { settings } = useAppStore.getState()
  return settings?.experimentalAppRail === true && settings.experimentalActivityCenter === true
}

/** Saves both settings; the preview stays up (and retryable) if the save fails. */
export async function keepAppRail(): Promise<void> {
  const initial = useAppStore.getState().appRailPreview
  if (!initial || initial.saving) {
    return
  }
  await waitForAppRailSettingsWrites(initial)
  const state = useAppStore.getState()
  const preview = state.appRailPreview
  if (!preview || preview.history !== initial.history || preview.saving) {
    return
  }
  useAppStore.setState({ appRailPreview: { ...preview, saving: true } })
  try {
    await appStoreActions.updateSettingsOrThrow({
      ...preview.preferences,
      experimentalAppRail: true,
      experimentalActivityCenter: true
    })
    if (!railAndInboxEnabled()) {
      throw new Error('App rail and Activity Center are no longer enabled')
    }
  } catch {
    useAppStore.setState((s) =>
      s.appRailPreview ? { appRailPreview: { ...s.appRailPreview, saving: false } } : s
    )
    toast.error(translate('appRail.intro.keepFailed', 'Couldn’t save the App rail. Try again.'))
    return
  }
  trackIntro('kept', true)
  // Rail edits made while Keep was saving apply on top of the kept settings.
  for (let saved = preview; ;) {
    await waitForAppRailSettingsWrites(saved)
    const latest = useAppStore.getState().appRailPreview
    const edits = Object.entries(latest?.preferences ?? {}).filter(
      ([key]) => latest?.preferenceEdits.get(key) !== saved.preferenceEdits.get(key)
    )
    if (!latest || edits.length === 0) {
      break
    }
    saved = latest
    await appStoreActions.updateSettings(Object.fromEntries(edits))
  }
  endIntro()
  toast.success(translate('appRail.intro.keptTitle', 'App rail and Activity Center are on'), {
    description: translate(
      'appRail.intro.keptDescription',
      'You can change or turn them off anytime in Settings.'
    ),
    action: {
      label: translate('appRail.intro.openSettings', 'Open Settings'),
      onClick: () => openAppRailSettings('settings_opened_after_keep')
    }
  })
}

function showDeclinedToast(): void {
  toast(translate('appRail.intro.declinedTitle', 'App rail stays off'), {
    description: translate(
      'appRail.intro.declinedDescription',
      'You can turn on App rail anytime in Settings › Appearance.'
    ),
    action: {
      label: translate('appRail.intro.openSettings', 'Open Settings'),
      onClick: () => openAppRailSettings('settings_opened_after_decline')
    }
  })
}

function restoredHistory(preview: AppRailPreview): AppRailPreview['history'] {
  const { history, workspaceHistory } = preview
  if (!workspaceHistory) {
    return history
  }
  if (preview.activeView === 'terminal') {
    return workspaceHistory
  }
  const { worktreeNavHistory: original, worktreeNavHistoryIndex: originalCursor } = history
  const { worktreeNavHistory: visits, worktreeNavHistoryIndex: cursor } = workspaceHistory
  let firstPage = originalCursor + 1
  while (firstPage > 0 && isViewEntry(original[firstPage - 1])) {
    firstPage--
  }
  if (visits === original && cursor === firstPage - 1) {
    return history
  }
  // Restore the page chain at the visited workspace without truncating Forward.
  const pages = original.slice(firstPage, originalCursor + 1)
  const prior = visits.slice(0, cursor + 1).concat(pages)
  const future = visits.filter(
    (_, index) =>
      index > cursor && (visits !== original || index < firstPage || index > originalCursor)
  )
  let overlap = Math.min(pages.length, future.length)
  while (
    overlap > 0 &&
    !pages
      .slice(-overlap)
      .every((page, i) => getHistoryEntryKey(page) === getHistoryEntryKey(future[i]))
  ) {
    overlap--
  }
  future.splice(0, overlap)
  const evict = Math.min(
    Math.max(0, prior.length - 1),
    Math.max(0, prior.length + future.length - MAX_WORKSPACE_HISTORY)
  )
  return {
    worktreeNavHistory: prior.concat(future).slice(evict, evict + MAX_WORKSPACE_HISTORY),
    worktreeNavHistoryIndex: prior.length - 1 - evict
  }
}

function restorePage(preview: AppRailPreview): void {
  returnToTerminalView({ getState: useAppStore.getState, setState: useAppStore.setState })
  const { page, history } = preview
  const entry = history.worktreeNavHistory[history.worktreeNavHistoryIndex]
  const restored = restoredHistory(preview)
  useAppStore.setState({
    ...restored,
    ...page,
    activeView: preview.activeView,
    automationsPageLocationRequest:
      preview.activeView !== 'terminal' &&
      typeof entry === 'object' &&
      entry.kind === 'automations-page'
        ? entry.location
        : page.automationsPageLocationRequest
  })
}

export function revertAppRailPreview(): void {
  navigateFromRail(() => {
    const state = useAppStore.getState()
    const preview = state.appRailPreview
    if (!preview || preview.saving) {
      return
    }
    trackIntro('reverted', true)
    restorePage(preview)
    appStoreActions.setSidebarBody(preview.sidebarBody)
    appStoreActions.setSidebarOpen(preview.sidebarOpen)
    endIntro()
    showDeclinedToast()
  })
}

/** Not now, × or Escape on the card. */
export function dismissAppRailIntro(): void {
  if (useAppStore.getState().appRailIntroStage !== 'intro') {
    return
  }
  trackIntro('dismissed')
  markIntroAnswered()
  endIntro()
}

/** The rail was turned on from Settings while the intro was open: that answers it, without a toast. */
export function settleAppRailIntroFromSettings(): void {
  // Keep's own save also turns the setting on; Keep records and closes that one.
  const state = useAppStore.getState()
  if (state.appRailPreview?.saving || state.appRailIntroStage === null) {
    return
  }
  trackIntro('enabled_in_settings', true)
  markIntroAnswered()
  endIntro()
}
