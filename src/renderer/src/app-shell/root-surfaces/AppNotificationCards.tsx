import { selectAgentCliMode } from '@/store/slices/runtime-host-updates/select-agent-cli-mode'
import { isAgentCliPromptBlocked } from '@/store/slices/runtime-host-updates/agent-cli-update-check-scope'
import { Suspense, type JSX } from 'react'
import type { TopLevelView } from '../../../../shared/ui-chrome/ui-chrome-types'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { CodexSharedSettingsNoticeCard } from '../../components/terminal-pane/provider-notices/codex-settings/CodexSharedSettingsNoticeCard'
import { NotificationCardStack } from '../../components/notifications/NotificationCardStack'
import { StarNagCard } from '../../components/star-nag/StarNagCard'
import { WorkspaceCleanupRunCard } from '../../components/workspace-cleanup/removal/run/WorkspaceCleanupRunCard'
import { isWorkspaceSidebarVisible } from '../../components/app-rail/app-rail-layout'
import { OverlayBoundary } from './app-root-surface-boundaries'
import { useAppStore } from '../../store/index'

const AgentCliUpdateCard = lazy(() =>
  import('../../components/agent-cli-update/AgentCliUpdateCard').then((module) => ({
    default: module.AgentCliUpdateCard
  }))
)

const ChatUiHereCornerCard = lazy(() =>
  import('../../components/feature-tips/ChatUiHereCornerCard').then((module) => ({
    default: module.ChatUiHereCornerCard
  }))
)
const UpdateCard = lazy(() =>
  import('../../components/maintenance/update-card/UpdateCard').then((module) => ({
    default: module.UpdateCard
  }))
)
const UnexpectedSignoutCard = lazy(() =>
  import('../../components/unexpected-signout/UnexpectedSignoutCard').then((module) => ({
    default: module.UnexpectedSignoutCard
  }))
)

const AgentCliAutoUpdateOptInCard = lazy(() =>
  import('../../components/agent-cli-update/AgentCliAutoUpdateOptInCard').then((module) => ({
    default: module.AgentCliAutoUpdateOptInCard
  }))
)

/** The bottom-right notification stack and every card that shares it. */
export function AppNotificationCards({
  activeView,
  shouldMountUpdateCard,
  chatUiHereCornerCardOpen,
  onChatUiHereCornerCardClose
}: {
  activeView: TopLevelView
  shouldMountUpdateCard: boolean
  chatUiHereCornerCardOpen: boolean
  onChatUiHereCornerCardClose: () => void
}): JSX.Element {
  // Keep the lazy card chunk unloaded until a host has CLI update state.
  const invite = useAppStore(
    (s) =>
      s.agentCliUpdatePromptPending &&
      !isAgentCliPromptBlocked(s) &&
      s.settings?.agentCliUpdateMode === undefined &&
      s.settings?.checkAgentCliUpdates === undefined
  )
  const cliCard = useAppStore((s) => s.agentCliUpdates.size > 0 && selectAgentCliMode(s) !== 'off')
  const suppressStandardCliToast = useAppStore(
    (s) => s.statusBarVisible || isWorkspaceSidebarVisible(activeView, s.sidebarOpen, s.settings)
  )

  return (
    <NotificationCardStack>
      {chatUiHereCornerCardOpen ? (
        <Suspense fallback={null}>
          <OverlayBoundary boundaryId="overlay.chat-ui-here-corner-card" resetKey={activeView}>
            <ChatUiHereCornerCard onClose={onChatUiHereCornerCardClose} />
          </OverlayBoundary>
        </Suspense>
      ) : null}
      {invite || (cliCard && !suppressStandardCliToast) ? (
        <Suspense fallback={null}>
          <OverlayBoundary boundaryId="overlay.agent-cli-update-card" resetKey={activeView}>
            {invite ? <AgentCliAutoUpdateOptInCard /> : <AgentCliUpdateCard />}
          </OverlayBoundary>
        </Suspense>
      ) : null}
      {shouldMountUpdateCard ? (
        <Suspense fallback={null}>
          <OverlayBoundary boundaryId="overlay.update-card" resetKey={activeView}>
            <UpdateCard />
          </OverlayBoundary>
        </Suspense>
      ) : null}
      <Suspense fallback={null}>
        <OverlayBoundary boundaryId="overlay.unexpected-signout" resetKey={activeView}>
          <UnexpectedSignoutCard />
        </OverlayBoundary>
      </Suspense>
      <OverlayBoundary boundaryId="overlay.workspace-cleanup-run" resetKey={activeView}>
        <WorkspaceCleanupRunCard />
      </OverlayBoundary>
      <OverlayBoundary boundaryId="overlay.star-nag" resetKey={activeView}>
        <StarNagCard />
      </OverlayBoundary>
      <OverlayBoundary boundaryId="overlay.codex-shared-settings-notice" resetKey={activeView}>
        <CodexSharedSettingsNoticeCard />
      </OverlayBoundary>
    </NotificationCardStack>
  )
}
