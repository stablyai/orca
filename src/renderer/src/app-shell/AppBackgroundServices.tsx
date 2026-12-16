import { Suspense } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { AiVaultTabTitleSyncGate } from '../lib/agent-session/history/title-sync/AiVaultTabTitleSyncGate'
import { TerminalSessionNameSyncGate } from '../lib/agent-session/history/session-names/TerminalSessionNameSyncGate'
import { SavedHostScopeWidenGate } from '../components/sidebar/worktree-list/listing/SavedHostScopeWidenGate'
import { RemoteHostBrowserControlNoticeHost } from '../components/browser-pane/remote-host-control/RemoteHostBrowserControlNoticeHost'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ActiveWorkspaceSyncGate } from './ActiveWorkspaceSyncGate'
import { StructuredAgentSessionAttentionBridge } from '../components/native-chat/session/attention/StructuredAgentSessionAttentionBridge'
import { StructuredAgentSessionStatusBridge } from '../components/native-chat/session/status/StructuredAgentSessionStatusBridge'
import { NativeChatVisualGuestThemePublisher } from '../components/native-chat/media/visuals/NativeChatVisualGuestThemePublisher'
import { usePairedMobileDevices } from '../components/mobile/paired-mobile-devices'
import { useBotsEnabled } from '../lib/bot-catalog'
import { isPairedWebClientWindow } from './chrome/desktop-window-chrome'

const DashboardPopoutBridge = lazy(
  () => import('../components/dashboard/popout-bridge/DashboardPopoutBridge')
)
// Session readiness never reverts, so mounting at ready matches the old enabled flag.
const WorkspacePortScanner = lazy(() =>
  import('../components/ports/WorkspacePortScanner').then((module) => ({
    default: module.WorkspacePortScanner
  }))
)
// Linux and Windows never load the macOS permission prompts.
const MacosTccPromptNoticeHost = lazy(() =>
  import('../hooks/MacosTccPromptNoticeHost').then((module) => ({
    default: module.MacosTccPromptNoticeHost
  }))
)
const AgentHibernationGate = lazy(() =>
  import('../lib/agent-session/hibernation/AgentHibernationGate').then((module) => ({
    default: module.AgentHibernationGate
  }))
)
// Mounting runs a full publish, so bots turned on (or loaded) late miss no mascot.
const BotSlackIconsPublisher = lazy(() =>
  import('../components/bots/BotSlackIconsPublisher').then((module) => ({
    default: module.BotSlackIconsPublisher
  }))
)
const AgentListVerdictPublisher = lazy(
  () => import('../components/activity/paired-clients/agent-list-verdict-publisher')
)

const renderNoFallback = (): null => null

/** Isolate a headless lazy service so a spent chunk-load failure never takes down the app root. */
function LazyBackgroundService({
  boundaryId,
  children
}: {
  boundaryId: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <RecoverableRenderErrorBoundary
      boundaryId={boundaryId}
      surface="app-root"
      fallback={renderNoFallback}
    >
      <Suspense fallback={null}>{children}</Suspense>
    </RecoverableRenderErrorBoundary>
  )
}

/** Isolate high-churn subscriptions from App rendering; services outlive their consuming surfaces. */
export function AppBackgroundServices(): React.JSX.Element {
  const workspaceSessionReady = useAppStoreKey('workspaceSessionReady')
  const dashboardPopoutEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.experimentalAgentDashboardPopout === true
  )
  // A browser client lists its phones too, but the server it is paired to publishes for them.
  const desktop = !isPairedWebClientWindow()
  const canPublishAgentList = desktop && Boolean(window.api.agentStatus?.publishListVerdicts)
  // The list builds on every agent update, so only a desktop with a paired phone pays for it.
  const { hasPairedDevice } = usePairedMobileDevices({ enabled: canPublishAgentList })
  // A Slack-linked bot's colored or dressed mascot is drawn here, from the bots list once anything loads it.
  const botsEnabled = useBotsEnabled()
  const agentHibernationEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.experimentalAgentHibernation === true
  )

  return (
    <>
      <NativeChatVisualGuestThemePublisher />
      {workspaceSessionReady ? (
        <LazyBackgroundService boundaryId="app.background.workspace-port-scanner">
          <WorkspacePortScanner />
        </LazyBackgroundService>
      ) : null}
      <ActiveWorkspaceSyncGate />
      {desktop && window.api?.platform?.get().platform === 'darwin' ? (
        <LazyBackgroundService boundaryId="app.background.macos-tcc-prompt-notice">
          <MacosTccPromptNoticeHost />
        </LazyBackgroundService>
      ) : null}
      <RemoteHostBrowserControlNoticeHost />
      {/* Keep agent-status retention subscriptions out of the App render tree. */}
      <AiVaultTabTitleSyncGate />
      <TerminalSessionNameSyncGate />
      <SavedHostScopeWidenGate />
      {dashboardPopoutEnabled ? (
        <LazyBackgroundService boundaryId="app.background.dashboard-popout-bridge">
          <DashboardPopoutBridge />
        </LazyBackgroundService>
      ) : null}
      {agentHibernationEnabled ? (
        <LazyBackgroundService boundaryId="app.background.agent-hibernation-gate">
          <AgentHibernationGate />
        </LazyBackgroundService>
      ) : null}
      {botsEnabled ? (
        <LazyBackgroundService boundaryId="app.background.bot-slack-icons-publisher">
          <BotSlackIconsPublisher />
        </LazyBackgroundService>
      ) : null}
      {/* Paired phones list agents with the desktop Agents list's verdicts; web clients have no host to tell. */}
      {canPublishAgentList && hasPairedDevice ? (
        <LazyBackgroundService boundaryId="app.background.agent-list-verdict-publisher">
          <AgentListVerdictPublisher />
        </LazyBackgroundService>
      ) : null}
      <StructuredAgentSessionStatusBridge />
      {/* Background chats have no mounted pane but still need completion attention. */}
      <StructuredAgentSessionAttentionBridge />
    </>
  )
}
