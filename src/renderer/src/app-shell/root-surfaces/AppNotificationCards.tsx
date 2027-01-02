import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import {
  effectiveAgentCliUpdateMode,
  agentCliPolicy,
  isAgentCliAutoUpdateByDefault,
  pendingAgentCliAutoUpdateDefault
} from '#shared/updater/agent-cli-update-mode'
import type { AppState } from '@/store/types'
import { Suspense, useEffect, useState, type JSX } from 'react'
import type { TopLevelView } from '#shared/ui-chrome/ui-chrome-types'
import type { FeatureTipId } from '#shared/feature-education/feature-tips'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { CodexSharedSettingsNoticeCard } from '../../components/terminal-pane/provider-notices/codex-settings/CodexSharedSettingsNoticeCard'
import { ClaudeThemeSyncOfferHost } from '../../components/terminal-pane/provider-notices/claude-theme-sync/ClaudeThemeSyncOfferCard'
import { FeatureTipCornerCards } from './FeatureTipCornerCards'
import { LanguagePackDiscoveryHost } from '../../components/languages/LanguagePackDiscoveryHost'
import { AppRailIntroHost } from '../../components/app-rail/intro/AppRailIntroHost'
import { SharedBotsCardHost } from '../../components/bots/shared-bots-card/SharedBotsCardHost'
import { AnnouncementGate } from '../../components/announcements/AnnouncementGate'
import { BotWorkIntroHost } from '../../components/bot-work-intro/BotWorkIntroHost'
import { SidebarSectionsIntroHost } from '../../components/sidebar/sections-intro/SidebarSectionsIntroHost'
import { UnifiedSidebarIntroHost } from '../../components/sidebar/unified-intro/UnifiedSidebarIntroHost'
import { ThreadsStatusTipHost } from '../../components/sidebar/threads/status-tip/ThreadsStatusTipHost'
import { useCornerCardTurn } from '@/lib/notifications/corner-card-turns'
import { NotificationCardStack } from '../../components/notifications/NotificationCardStack'
import { StarNagCard } from '../../components/star-nag/StarNagCard'
import { WorkspaceCleanupRunCard } from '../../components/workspace-cleanup/removal/run/WorkspaceCleanupRunCard'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { OverlayBoundary } from './app-root-surface-boundaries'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'

const AgentCliUpdateCard = lazy(() =>
  import('../../components/agent-cli-update/AgentCliUpdateCard').then((module) => ({
    default: module.AgentCliUpdateCard
  }))
)

const AgentCliAutoUpdateCard = lazy(() =>
  import('../../components/agent-cli-update/AgentCliAutoUpdateCard').then((module) => ({
    default: module.AgentCliAutoUpdateCard
  }))
)

const UpdateCard = lazy(() =>
  import('../../components/maintenance/update-card/UpdateCard').then((module) => ({
    default: module.UpdateCard
  }))
)
const KeepChangesUpdateCard = lazy(() =>
  import('../../components/maintenance/keep-changes/KeepChangesUpdateCard').then((module) => ({
    default: module.KeepChangesUpdateCard
  }))
)
const UnexpectedSignoutCard = lazy(() =>
  import('../../components/unexpected-signout/UnexpectedSignoutCard').then((module) => ({
    default: module.UnexpectedSignoutCard
  }))
)

// Same pause as the CLI check, so the card stays out of launch.
const AUTO_UPDATE_CARD_DELAY_MS = 15_000

function agentCliUpdatesOffered({
  agentCliUpdates,
  settings,
  orcaProfileAuthStatus
}: Pick<AppState, 'agentCliUpdates' | 'settings' | 'orcaProfileAuthStatus'>) {
  if (!agentCliUpdates.size) {
    return false
  }
  const mode = effectiveAgentCliUpdateMode(settings, agentCliPolicy(orcaProfileAuthStatus))
  return !(mode === 'off' && agentCliUpdates.size === 1 && agentCliUpdates.has(''))
}

function agentCliUpdateRunning({ agentCliUpdates }: Pick<AppState, 'agentCliUpdates'>) {
  return Array.from(agentCliUpdates.values()).some((host) => Object.keys(host.runs).length > 0)
}

/** Whether the default-on card is due, and whether it has had its pause. */
function useAgentCliAutoUpdateCard(onboardingClosed: boolean) {
  const available = isMainWindow() && !isPairedWebClientWindow() && !!window.api?.agentCliAutoUpdate
  const firstDay = useAppStoreKey(
    'settings',
    (settings) => available && pendingAgentCliAutoUpdateDefault(settings) !== undefined
  )
  // Closing onboarding can end an overdue first day; checking on load covers a missed close.
  useEffect(() => {
    if (onboardingClosed && firstDay) {
      void window.api.agentCliAutoUpdate.evaluate()
    }
  }, [onboardingClosed, firstDay])

  const [answered, setAnswered] = useState(false)
  const due = useAppStoreFieldsWhen(
    available && onboardingClosed && !answered,
    ['settings', 'orcaProfileAuthStatus'],
    (s) =>
      isAgentCliAutoUpdateByDefault(s.settings) &&
      agentCliPolicy(s.orcaProfileAuthStatus) === 'member',
    false
  )
  const [ready, setReady] = useState(false)
  useEffect(() => {
    if (!due) {
      return
    }
    const timer = window.setTimeout(() => setReady(true), AUTO_UPDATE_CARD_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [due])
  return { due, ready, close: () => setAnswered(true) }
}

/** The bottom-right notification stack and every card that shares it. An optional card joins the line in corner-card-turns.ts. */
export function AppNotificationCards({
  activeView,
  shouldMountUpdateCard,
  nudgesAllowed,
  dueFeatureTipIds,
  onboardingClosedAt
}: {
  activeView: TopLevelView
  shouldMountUpdateCard: boolean
  /** False until onboarding has settled, and in every window but the main one. */
  nudgesAllowed: boolean
  dueFeatureTipIds: readonly FeatureTipId[]
  /** Undefined until onboarding state loads; null while onboarding is still open. */
  onboardingClosedAt: number | null | undefined
}): JSX.Element {
  const mainWindow = isMainWindow()
  const autoUpdate = useAgentCliAutoUpdateCard(typeof onboardingClosedAt === 'number')
  const statusBarVisible = useAppStoreKey('statusBarVisible')
  // Keep the lazy card chunk unloaded until the main window has CLI update state.
  const mountCliCard = useAppStoreFieldsWhen(
    mainWindow && !statusBarVisible,
    ['agentCliUpdates', 'settings', 'orcaProfileAuthStatus'],
    (s) =>
      agentCliUpdatesOffered(s) &&
      // The announcement replaces an offer, but never hides an update in progress.
      (!autoUpdate.due || agentCliUpdateRunning(s)),
    false
  )

  const keepingChanges = useAppStoreKey(
    'keepChangesUpdate',
    (snapshot) => snapshot !== null && snapshot.status.phase !== 'idle'
  )
  const autoUpdateTurn = useCornerCardTurn('agent-auto-update', autoUpdate.due && autoUpdate.ready)
  const railIntroOpen = useAppStoreKey('appRailIntroStage', (stage) => stage === 'intro')
  const railIntro = mainWindow ? (
    <OverlayBoundary boundaryId="overlay.app-rail-intro" resetKey={activeView}>
      <AppRailIntroHost nudgesAllowed={nudgesAllowed && !isPairedWebClientWindow()} />
    </OverlayBoundary>
  ) : null

  return (
    <>
      {/* Its preview bar hangs from the window's top edge, outside the stack. */}
      {!railIntroOpen ? railIntro : null}
      {mainWindow ? (
        <OverlayBoundary boundaryId="overlay.sidebar-sections-intro" resetKey={activeView}>
          <SidebarSectionsIntroHost />
        </OverlayBoundary>
      ) : null}
      <NotificationCardStack>
        {railIntroOpen ? railIntro : null}
        {mainWindow ? (
          <OverlayBoundary boundaryId="overlay.unified-sidebar-intro" resetKey={activeView}>
            <UnifiedSidebarIntroHost />
          </OverlayBoundary>
        ) : null}
        {mainWindow ? (
          <>
            <OverlayBoundary boundaryId="overlay.feature-tip-corner-card" resetKey={activeView}>
              <FeatureTipCornerCards dueTipIds={dueFeatureTipIds} />
            </OverlayBoundary>
            <OverlayBoundary boundaryId="overlay.threads-status-tip" resetKey={activeView}>
              <ThreadsStatusTipHost nudgesAllowed={nudgesAllowed} />
            </OverlayBoundary>
            <OverlayBoundary boundaryId="overlay.language-pack-discovery" resetKey={activeView}>
              <LanguagePackDiscoveryHost nudgesAllowed={nudgesAllowed} />
            </OverlayBoundary>
            <OverlayBoundary boundaryId="overlay.claude-theme-sync-offer" resetKey={activeView}>
              <ClaudeThemeSyncOfferHost nudgesAllowed={nudgesAllowed} />
            </OverlayBoundary>
          </>
        ) : null}
        {mainWindow &&
        nudgesAllowed &&
        typeof onboardingClosedAt === 'number' &&
        !isPairedWebClientWindow() ? (
          <OverlayBoundary boundaryId="overlay.announcement" resetKey={activeView}>
            <AnnouncementGate joinedAt={onboardingClosedAt} />
          </OverlayBoundary>
        ) : null}
        {autoUpdateTurn ? (
          <Suspense fallback={null}>
            <OverlayBoundary boundaryId="overlay.agent-cli-auto-update-card" resetKey={activeView}>
              <AgentCliAutoUpdateCard onClose={autoUpdate.close} />
            </OverlayBoundary>
          </Suspense>
        ) : null}
        {mountCliCard ? (
          <Suspense fallback={null}>
            <OverlayBoundary boundaryId="overlay.agent-cli-update-card" resetKey={activeView}>
              <AgentCliUpdateCard />
            </OverlayBoundary>
          </Suspense>
        ) : null}
        {mainWindow && shouldMountUpdateCard ? (
          <Suspense fallback={null}>
            <OverlayBoundary boundaryId="overlay.update-card" resetKey={activeView}>
              <UpdateCard />
            </OverlayBoundary>
          </Suspense>
        ) : null}
        {mainWindow && keepingChanges ? (
          <Suspense fallback={null}>
            <OverlayBoundary boundaryId="overlay.keep-changes-update" resetKey={activeView}>
              <KeepChangesUpdateCard />
            </OverlayBoundary>
          </Suspense>
        ) : null}
        {mainWindow ? (
          <Suspense fallback={null}>
            <OverlayBoundary boundaryId="overlay.unexpected-signout" resetKey={activeView}>
              <UnexpectedSignoutCard />
            </OverlayBoundary>
          </Suspense>
        ) : null}
        <OverlayBoundary boundaryId="overlay.workspace-cleanup-run" resetKey={activeView}>
          <WorkspaceCleanupRunCard />
        </OverlayBoundary>
        {mainWindow ? (
          <OverlayBoundary boundaryId="overlay.star-nag" resetKey={activeView}>
            <StarNagCard />
          </OverlayBoundary>
        ) : null}
        {mainWindow ? (
          <OverlayBoundary boundaryId="overlay.codex-shared-settings-notice" resetKey={activeView}>
            <CodexSharedSettingsNoticeCard />
          </OverlayBoundary>
        ) : null}
        {mainWindow ? (
          <OverlayBoundary boundaryId="overlay.shared-bots-card" resetKey={activeView}>
            <SharedBotsCardHost />
          </OverlayBoundary>
        ) : null}
        {mainWindow ? (
          <OverlayBoundary boundaryId="overlay.bot-work-intro" resetKey={activeView}>
            <BotWorkIntroHost onboarded={typeof onboardingClosedAt === 'number'} />
          </OverlayBoundary>
        ) : null}
      </NotificationCardStack>
    </>
  )
}
