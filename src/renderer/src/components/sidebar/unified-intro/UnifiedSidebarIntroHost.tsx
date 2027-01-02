import { Suspense, useEffect } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { selectSidebarShowingAgents } from '@/lib/activity-center-enabled'
import { PROJECTS_SECTION_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import { selectProjectsListed, sidebarSectionVisibility } from '../sidebar-section-visibility'
import { appStoreActions } from '@/store/actions'
import { selectStartPageShown } from '@/store/slices/ui/start-page-state'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { sidebarPreviewActive } from '#shared/settings/sidebar-sections-intro'
import { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'
import { offersUnifiedSidebar } from '#shared/settings/unified-sidebar-intro'
import { openWorkspaceCreationComposerWithTourHandoff } from '../../contextual-tours/workspace-creation-tour-handoff'
import { selectWorkspaceListShown } from '@/components/app-rail/app-rail-layout'
import { returnToTerminalView } from '@/components/app-rail/app-rail-navigation'
import { useCornerCardTurn } from '@/lib/notifications/corner-card-turns'
import { PromoCardImpression, trackPromoCard } from '@/lib/notifications/promo-card-telemetry'
import {
  closeOutro,
  finishLauncherIntro,
  showIntroSaveError,
  useLauncherIntro
} from './launcher-intro'

const UnifiedSidebarIntroCard = lazy(() =>
  import('./UnifiedSidebarIntroCard').then((module) => ({
    default: module.UnifiedSidebarIntroCard
  }))
)

const UnifiedSidebarOutroCard = lazy(() =>
  import('./UnifiedSidebarOutroCard').then((module) => ({
    default: module.UnifiedSidebarOutroCard
  }))
)

type IntroPatch = Parameters<typeof appStoreActions.updateSettings>[0]

/** One-time Unified sidebar offer; mounted once in the main window. The launcher introduces itself from there. */
export function UnifiedSidebarIntroHost(): React.JSX.Element | null {
  const settings = useAppStoreKey('settings')
  const saving = useLauncherIntro((state) => state.saving)
  const sectionsPreviewed = useLauncherIntro((state) => state.deferred)
  const preview = sidebarPreviewActive(settings?.sidebarSectionsIntro)
  useEffect(() => {
    if (preview) {
      useLauncherIntro.setState({ deferred: true })
    }
  }, [preview])
  const outro = useLauncherIntro((state) => state.outro)
  const open = useLauncherIntro((state) => state.open)
  const projectsListed = useAppStoreFields(
    ['settings', 'orcaProfileAuthStatus'],
    selectProjectsListed
  )
  // The options menu and Settings can answer the hint too; hiding Projects removes its button.
  const answered =
    !settings?.experimentalUnifiedSidebar || showsThreadListOnly(settings) || !projectsListed
  useEffect(() => {
    if (open && answered) {
      finishLauncherIntro()
    }
  }, [open, answered])
  const blocked = useAppStoreFields(
    ['activeView', 'activeContextualTourId', 'activeModal', 'appRailIntroStage'],
    (s) =>
      s.activeView === 'settings' ||
      s.activeContextualTourId !== null ||
      s.activeModal !== 'none' ||
      s.appRailIntroStage === 'preview'
  )
  const optionsButtonShown = useAppStoreFields(
    [
      'settings',
      'orcaProfileAuthStatus',
      'activeView',
      'sidebarOpen',
      'sidebarBody',
      'appRailIntroStage',
      'worktreeCardsIntroKeptHintOpen'
    ],
    (s) =>
      selectWorkspaceListShown(s) &&
      s.settings?.experimentalUnifiedSidebar === true &&
      selectProjectsListed(s) &&
      !selectSidebarShowingAgents(s) &&
      !s.worktreeCardsIntroKeptHintOpen
  )
  const hasTurn = useCornerCardTurn(
    'unified-sidebar-intro',
    !blocked && !sectionsPreviewed && offersUnifiedSidebar(settings)
  )
  const unified = settings?.experimentalUnifiedSidebar
  useEffect(() => {
    if (outro && unified === false) {
      closeOutro()
    }
  }, [outro, unified])
  // Without its button, the way back shows in the corner.
  if (outro && unified && !blocked && !optionsButtonShown) {
    return (
      <Suspense fallback={null}>
        <UnifiedSidebarOutroCard />
      </Suspense>
    )
  }
  if (!hasTurn) {
    return null
  }

  return (
    <Suspense fallback={null}>
      <PromoCardImpression card="unified-sidebar-intro" />
      <UnifiedSidebarIntroCard
        saving={saving}
        onDismiss={() => void answer(false)}
        onPreview={() => void answer(true)}
      />
    </Suspense>
  )
}

async function answer(accept: boolean): Promise<void> {
  const current = useAppStore.getState()
  if (
    !current.settings ||
    !offersUnifiedSidebar(current.settings) ||
    useLauncherIntro.getState().saving
  ) {
    return
  }
  const patch: IntroPatch = { unifiedSidebarIntro: 'dismissed' }
  if (current.settings.sidebarSectionsIntro === 'ready') {
    patch.sidebarSectionsIntro = 'dismissed'
  }
  if (accept) {
    patch.experimentalUnifiedSidebar = true
    const sections = sidebarSectionVisibility(
      { ...current.settings, experimentalUnifiedSidebar: true },
      selectBotsEnabled(current)
    )
    if (!sections.projects) {
      patch.unifiedSidebarView = {
        ...current.settings.unifiedSidebarView,
        showProjectsSection: true
      }
    }
  }
  useLauncherIntro.setState({ saving: true })
  try {
    await appStoreActions.updateSettingsOrThrow(patch)
    // A concurrent settings write can supersede publication of this one.
    if (useAppStore.getState().settings?.unifiedSidebarIntro !== 'dismissed') {
      await appStoreActions.fetchSettings()
    }
    const state = useAppStore.getState()
    if (state.settings?.unifiedSidebarIntro !== 'dismissed') {
      showIntroSaveError()
      return
    }
    trackPromoCard('unified-sidebar-intro', accept ? 'accepted' : 'dismissed')
    if (!accept) {
      return
    }
    if (
      !state.settings.experimentalUnifiedSidebar ||
      state.activeModal !== 'none' ||
      state.activeView === 'settings' ||
      state.activeContextualTourId !== null
    ) {
      return
    }
    returnToTerminalView({ getState: useAppStore.getState, setState: useAppStore.setState })
    appStoreActions.setSidebarBody('workspaces')
    appStoreActions.setSidebarOpen(true)
    if (state.collapsedGroups.has(PROJECTS_SECTION_GROUP_KEY)) {
      appStoreActions.toggleCollapsedGroup(PROJECTS_SECTION_GROUP_KEY)
    }
    openWorkspaceCreationComposerWithTourHandoff()
    if (selectStartPageShown(useAppStore.getState())) {
      useLauncherIntro.setState({ open: true })
    }
  } catch {
    showIntroSaveError()
  } finally {
    useLauncherIntro.setState({ saving: false })
  }
}
