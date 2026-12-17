import { Suspense } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { AgentHibernationGate } from '../lib/agent-session/hibernation/AgentHibernationGate'
import { AiVaultTabTitleSyncGate } from '../lib/agent-session/history/title-sync/AiVaultTabTitleSyncGate'
import { TerminalSessionNameSyncGate } from '../lib/agent-session/history/session-names/TerminalSessionNameSyncGate'
import { WorkspacePortScanner } from '../components/ports/WorkspacePortScanner'
import { SavedHostScopeWidenGate } from '../components/sidebar/worktree-list/listing/SavedHostScopeWidenGate'
import { MacosTccPromptNoticeHost } from '../hooks/MacosTccPromptNoticeHost'
import { RemoteHostBrowserControlNoticeHost } from '../components/browser-pane/remote-host-control/RemoteHostBrowserControlNoticeHost'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ActiveWorkspaceSyncGate } from './ActiveWorkspaceSyncGate'
import { StructuredAgentSessionAttentionBridge } from '../components/native-chat/session/attention/StructuredAgentSessionAttentionBridge'
import { StructuredAgentSessionStatusBridge } from '../components/native-chat/session/status/StructuredAgentSessionStatusBridge'
import { NativeChatVisualGuestThemePublisher } from '../components/native-chat/media/visuals/NativeChatVisualGuestThemePublisher'
import { usePairedMobileDevices } from '../components/mobile/paired-mobile-devices'
import { HarnessDecisionAttentionBridge } from '../attention/harness-decision-attention-bridge'
import { ReconnectAttentionBridge } from '../attention/reconnect-attention-bridge'
import { ClaudeArtifactChangesPoller } from '../components/claude-artifact-panel/ClaudeArtifactChangesPoller'
import { ClaudeArtifactOverlayHost } from '../components/claude-artifact-panel/ClaudeArtifactOverlayHost'
import { ClaudeArtifactTerminalNotices } from '../components/claude-artifact-panel/ClaudeArtifactTerminalNotices'
import { useBotSlackIcons } from '../components/bots/use-bot-slack-icons'
import { isPairedWebClientWindow } from './chrome/desktop-window-chrome'

const DashboardPopoutBridge = lazy(
  () => import('../components/dashboard/popout-bridge/DashboardPopoutBridge')
)
const AgentListVerdictPublisher = lazy(
  () => import('../components/activity/paired-clients/agent-list-verdict-publisher')
)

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
  useBotSlackIcons()

  return (
    <>
      <NativeChatVisualGuestThemePublisher />
      <WorkspacePortScanner enabled={workspaceSessionReady} />
      <ActiveWorkspaceSyncGate />
      {desktop && window.api?.platform?.get().platform === 'darwin' ? (
        <MacosTccPromptNoticeHost />
      ) : null}
      <RemoteHostBrowserControlNoticeHost />
      {/* Keep agent-status retention subscriptions out of the App render tree. */}
      <AiVaultTabTitleSyncGate />
      <TerminalSessionNameSyncGate />
      <SavedHostScopeWidenGate />
      {dashboardPopoutEnabled ? (
        <Suspense fallback={null}>
          <DashboardPopoutBridge />
        </Suspense>
      ) : null}
      <AgentHibernationGate />
      {/* Paired phones list agents with the desktop Agents list's verdicts; web clients have no host to tell. */}
      {canPublishAgentList && hasPairedDevice ? (
        <Suspense fallback={null}>
          <AgentListVerdictPublisher />
        </Suspense>
      ) : null}
      <StructuredAgentSessionStatusBridge />
      {/* Background chats have no mounted pane but still need completion attention. */}
      <StructuredAgentSessionAttentionBridge />
      {/* Harness agents have no tab, so a run awaiting a decision alerts from here. */}
      <HarnessDecisionAttentionBridge />
      {/* A host's reconnect replays each missed completion; only the first one sounds and bounces. */}
      <ReconnectAttentionBridge />
      {/* One reader of Claude artifact changes for cards, panels and terminal notices. */}
      <ClaudeArtifactChangesPoller />
      <ClaudeArtifactOverlayHost />
      <ClaudeArtifactTerminalNotices />
    </>
  )
}
