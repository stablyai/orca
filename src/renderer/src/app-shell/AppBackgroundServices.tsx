import { Suspense, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { AgentHibernationGate } from '../lib/agent-session/hibernation/AgentHibernationGate'
import { AiVaultTabTitleSyncGate } from '../lib/agent-session/history/title-sync/AiVaultTabTitleSyncGate'
import { TerminalSessionNameSyncGate } from '../lib/agent-session/history/session-names/TerminalSessionNameSyncGate'
import { WorkspacePortScanner } from '../components/ports/WorkspacePortScanner'
import { SavedHostScopeWidenGate } from '../components/sidebar/worktree-list/listing/SavedHostScopeWidenGate'
import { MacosTccPromptNoticeHost } from '../hooks/MacosTccPromptNoticeHost'
import { RemoteHostBrowserControlNoticeHost } from '../components/browser-pane/remote-host-control/RemoteHostBrowserControlNoticeHost'
import { useAppStore } from '../store/index'
import { ActiveWorkspaceSyncGate } from './ActiveWorkspaceSyncGate'
import { usePairedMobileDevices } from '../components/mobile/paired-mobile-devices'
import { useBotSlackIcons } from '../components/bots/use-bot-slack-icons'
import { isPairedWebClientWindow } from './chrome/desktop-window-chrome'

const EditorBackgroundServices = lazy(() => import('./EditorBackgroundServices'))
const StructuredAgentSessionAttentionBridge = lazy(() =>
  import('../components/native-chat/session/attention/StructuredAgentSessionAttentionBridge').then(
    (module) => ({ default: module.StructuredAgentSessionAttentionBridge })
  )
)
const StructuredAgentSessionStatusBridge = lazy(() =>
  import('../components/native-chat/session/status/StructuredAgentSessionStatusBridge').then(
    (module) => ({ default: module.StructuredAgentSessionStatusBridge })
  )
)
const NativeChatVisualGuestThemePublisher = lazy(() =>
  import('../components/native-chat/media/visuals/NativeChatVisualGuestThemePublisher').then(
    (module) => ({ default: module.NativeChatVisualGuestThemePublisher })
  )
)
const DashboardPopoutBridge = lazy(
  () => import('../components/dashboard/popout-bridge/DashboardPopoutBridge')
)
const AgentListVerdictPublisher = lazy(
  () => import('../components/activity/paired-clients/agent-list-verdict-publisher')
)

/** Isolate high-churn subscriptions from App rendering; services outlive their consuming surfaces. */
export function AppBackgroundServices(): React.JSX.Element {
  const workspaceSessionReady = useAppStore((s) => s.workspaceSessionReady)
  const hasOpenEditorFiles = useAppStore((s) => s.openFiles.length > 0)
  const [editorServicesMounted, setEditorServicesMounted] = useState(false)
  if (hasOpenEditorFiles && !editorServicesMounted) {
    setEditorServicesMounted(true)
  }
  const dashboardPopoutEnabled = useAppStore(
    (s) => s.settings?.experimentalAgentDashboardPopout === true
  )
  // A browser client lists its phones too, but the server it is paired to publishes for them.
  const canPublishAgentList =
    !isPairedWebClientWindow() && Boolean(window.api.agentStatus?.publishListVerdicts)
  // The list builds on every agent update, so only a desktop with a paired phone pays for it.
  const { hasPairedDevice } = usePairedMobileDevices({ enabled: canPublishAgentList })
  // A Slack-linked bot's colored or dressed mascot is drawn here, from the bots list once anything loads it.
  useBotSlackIcons()

  return (
    <>
      <Suspense fallback={null}>
        <NativeChatVisualGuestThemePublisher />
      </Suspense>
      {editorServicesMounted || hasOpenEditorFiles ? (
        <Suspense fallback={null}>
          <EditorBackgroundServices />
        </Suspense>
      ) : null}
      <WorkspacePortScanner enabled={workspaceSessionReady} />
      <ActiveWorkspaceSyncGate />
      {/* Keep permission notices available across app surfaces. */}
      <MacosTccPromptNoticeHost />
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
      <Suspense fallback={null}>
        <StructuredAgentSessionStatusBridge />
        {/* Background chats have no mounted pane but still need completion attention. */}
        <StructuredAgentSessionAttentionBridge />
      </Suspense>
    </>
  )
}
