import { followReceipts, useCliInbox } from '@/components/agent-cli-update/cli-inbox'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import {
  effectiveAgentCliUpdateMode,
  agentCliPolicy
} from '../../../../shared/updater/agent-cli-update-mode'
import type { AppState } from '@/store/types'
import { Suspense, useEffect, type JSX } from 'react'
import type { TopLevelView } from '../../../../shared/ui-chrome/ui-chrome-types'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { CodexSharedSettingsNoticeCard } from '../../components/terminal-pane/provider-notices/codex-settings/CodexSharedSettingsNoticeCard'
import { NotificationCardStack } from '../../components/notifications/NotificationCardStack'
import { StarNagCard } from '../../components/star-nag/StarNagCard'
import { WorkspaceCleanupRunCard } from '../../components/workspace-cleanup/removal/run/WorkspaceCleanupRunCard'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { OverlayBoundary } from './app-root-surface-boundaries'
import { useAppStore } from '../../store/index'

const CliNotice = lazy(() =>
  import('@/components/agent-cli-update/CliReceipts').then((m) => ({ default: m.CliNotice }))
)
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

// The CLI invitation is independent of the app updater's sidebar pill.
function agentCliCardGate({ agentCliUpdates, settings, orcaProfileAuthStatus }: AppState) {
  if (!agentCliUpdates.size) {
    return null
  }
  const policy = agentCliPolicy(orcaProfileAuthStatus)
  const mode = effectiveAgentCliUpdateMode(settings, policy)
  if (mode === 'off' && agentCliUpdates.size === 1 && agentCliUpdates.has('')) {
    return null
  }
  const local = agentCliUpdates.get('')
  if (
    local &&
    settings &&
    settings.agentCliUpdateMode === undefined &&
    policy === 'member' &&
    mode === 'remind' &&
    !local.runs.claude &&
    !isPairedWebClientWindow() &&
    window.api?.agentCliAutoUpdate
  ) {
    return settings.agentCliAutoUpdatePromptSeen ? 'seen' : 'invite'
  }
  return 'standard'
}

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
  const mainWindow = isMainWindow()
  useEffect(() => (mainWindow ? followReceipts() : undefined), [mainWindow])
  const notice = useCliInbox((s) => mainWindow && s.announcements.length > 0)
  // Keep the lazy card chunk unloaded until the main window has CLI update state.
  const cliCard = useAppStore((s) => (mainWindow ? agentCliCardGate(s) : null))
  const suppressStandardCliToast = useAppStore((s) => s.statusBarVisible)
  const mountCliCard = cliCard !== null && (!suppressStandardCliToast || cliCard !== 'standard')

  return (
    <NotificationCardStack>
      {notice && (
        <Suspense fallback={null}>
          <OverlayBoundary boundaryId="overlay.cli-receipts" resetKey={activeView}>
            <CliNotice />
          </OverlayBoundary>
        </Suspense>
      )}
      {mainWindow && chatUiHereCornerCardOpen ? (
        <Suspense fallback={null}>
          <OverlayBoundary boundaryId="overlay.chat-ui-here-corner-card" resetKey={activeView}>
            <ChatUiHereCornerCard onClose={onChatUiHereCornerCardClose} />
          </OverlayBoundary>
        </Suspense>
      ) : null}
      {mountCliCard && cliCard ? (
        <Suspense fallback={null}>
          <OverlayBoundary boundaryId="overlay.agent-cli-update-card" resetKey={activeView}>
            <AgentCliUpdateCard gate={cliCard} inviteOnly={suppressStandardCliToast} />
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
    </NotificationCardStack>
  )
}
