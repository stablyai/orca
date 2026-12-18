import { useEffect } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { LazyBackgroundService } from './LazyBackgroundService'
import { AiVaultTabTitleSyncGate } from '../lib/agent-session/history/title-sync/AiVaultTabTitleSyncGate'
import { TerminalSessionNameSyncGate } from '../lib/agent-session/history/session-names/TerminalSessionNameSyncGate'
import { SavedHostScopeWidenGate } from '../components/sidebar/worktree-list/listing/SavedHostScopeWidenGate'
import { RemoteHostBrowserControlNoticeHost } from '../components/browser-pane/remote-host-control/RemoteHostBrowserControlNoticeHost'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ActiveWorkspaceSyncGate } from './ActiveWorkspaceSyncGate'
import { usePairedMobileDevices } from '../components/mobile/paired-mobile-devices'
import { HarnessDecisionAttentionBridge } from '../attention/harness-decision-attention-bridge'
import { ReconnectAttentionBridge } from '../attention/reconnect-attention-bridge'
import { ClaudeArtifactChangesPoller } from '../components/claude-artifact-panel/ClaudeArtifactChangesPoller'
import { ClaudeArtifactOverlayHost } from '../components/claude-artifact-panel/ClaudeArtifactOverlayHost'
import { ClaudeArtifactTerminalNotices } from '../components/claude-artifact-panel/ClaudeArtifactTerminalNotices'
import { useBotsEnabled, useHasListedBot, useHasSyncedConnectorBot } from '../lib/bot-catalog'
import { isPairedWebClientWindow } from './chrome/desktop-window-chrome'
import { RightSidebarBotBadgeSource } from '../components/right-sidebar/activity-bar/right-sidebar-bot-badge-source-lazy'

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
// Headless native-chat projections reconcile from store state on mount, so they need not ship in the boot graph.
const NativeChatVisualGuestThemePublisher = lazy(() =>
  import('../components/native-chat/media/visuals/NativeChatVisualGuestThemePublisher').then(
    (module) => ({ default: module.NativeChatVisualGuestThemePublisher })
  )
)
const StructuredAgentSessionStatusBridge = lazy(() =>
  import('../components/native-chat/session/status/StructuredAgentSessionStatusBridge').then(
    (module) => ({ default: module.StructuredAgentSessionStatusBridge })
  )
)
const StructuredAgentSessionAttentionBridge = lazy(() =>
  import('../components/native-chat/session/attention/StructuredAgentSessionAttentionBridge').then(
    (module) => ({ default: module.StructuredAgentSessionAttentionBridge })
  )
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
  const botsEnabled = useBotsEnabled()
  // Bots with no synced connector have no icon to draw, so the publisher stays unloaded until one is listed.
  const hasSyncedBot = useHasSyncedConnectorBot(botsEnabled)
  const hasListedBot = useHasListedBot(botsEnabled)
  const warmBotBadges = botsEnabled && hasListedBot
  useEffect(() => {
    // Warm so a later-opened right sidebar shows any bot's badges without a 0-to-N jump.
    if (warmBotBadges) {
      RightSidebarBotBadgeSource.preload()
    }
  }, [warmBotBadges])
  const agentHibernationEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.experimentalAgentHibernation === true
  )

  return (
    <>
      <LazyBackgroundService boundaryId="app.background.native-chat-visual-guest-theme">
        <NativeChatVisualGuestThemePublisher />
      </LazyBackgroundService>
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
      {botsEnabled && hasSyncedBot ? (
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
      <LazyBackgroundService boundaryId="app.background.structured-session-status">
        <StructuredAgentSessionStatusBridge />
      </LazyBackgroundService>
      {/* Background chats have no mounted pane but still need completion attention. */}
      <LazyBackgroundService boundaryId="app.background.structured-session-attention">
        <StructuredAgentSessionAttentionBridge />
      </LazyBackgroundService>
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
