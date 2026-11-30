import { Suspense, useEffect, useState, type JSX } from 'react'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { agentCliUpdateCardHostEligible } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import type { TopLevelView } from '../../../../shared/ui-chrome/ui-chrome-types'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { CodexSharedSettingsNoticeCard } from '../../components/terminal-pane/provider-notices/codex-settings/CodexSharedSettingsNoticeCard'
import { NotificationCardStack } from '../../components/notifications/NotificationCardStack'
import { StarNagCard } from '../../components/star-nag/StarNagCard'
import { WorkspaceCleanupRunCard } from '../../components/workspace-cleanup/removal/run/WorkspaceCleanupRunCard'
import { OverlayBoundary } from './app-root-surface-boundaries'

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

const AGENT_CLI_UPDATE_CARD_ENABLED = true

/** Whether any eligible host offers an update; rescans the offers only when they change. */
function createAgentCliUpdateOfferSelector(): (state: AppState) => boolean {
  let offers: AppState['agentCliUpdates'] | undefined
  let offerHosts: string[] = []
  return (state) => {
    if (state.agentCliUpdates !== offers) {
      offers = state.agentCliUpdates
      offerHosts = [...offers].flatMap(([key, host]) =>
        host.updates.some(({ runnable, command }) => runnable || command) ? [key] : []
      )
    }
    return offerHosts.some((key) => agentCliUpdateCardHostEligible(state, key))
  }
}

function AgentCliUpdateCardAdmission({
  activeView
}: {
  activeView: TopLevelView
}): JSX.Element | null {
  const [admitted, setAdmitted] = useState(false)
  const [hasOffer] = useState(createAgentCliUpdateOfferSelector)
  // Once admitted the card watches offers itself; this stops scanning them.
  const eligible = useAppStore((state) => admitted || hasOffer(state))
  useEffect(() => {
    if (eligible) {
      setAdmitted(true)
    }
  }, [eligible])
  return admitted ? (
    <Suspense fallback={null}>
      <OverlayBoundary boundaryId="overlay.agent-cli-update-card" resetKey={activeView}>
        <AgentCliUpdateCard />
      </OverlayBoundary>
    </Suspense>
  ) : null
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
  return (
    <NotificationCardStack>
      {chatUiHereCornerCardOpen ? (
        <Suspense fallback={null}>
          <OverlayBoundary boundaryId="overlay.chat-ui-here-corner-card" resetKey={activeView}>
            <ChatUiHereCornerCard onClose={onChatUiHereCornerCardClose} />
          </OverlayBoundary>
        </Suspense>
      ) : null}
      {AGENT_CLI_UPDATE_CARD_ENABLED ? (
        <AgentCliUpdateCardAdmission activeView={activeView} />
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
