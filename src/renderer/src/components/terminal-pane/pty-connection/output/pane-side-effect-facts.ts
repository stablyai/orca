import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { useAppStore } from '@/store'
import { registerTerminalSideEffectFactConsumer } from '../../pty-transport/output/terminal-side-effect-facts-handler'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

export function bindPaneSideEffectFacts(session: ConnectPanePtySession): void {
  // Main-authority facts replace byte parsers as the single policy consumer; title snapshots restore metadata without attention replay.
  session.unregisterSideEffectFactConsumer = null
  session.registerSideEffectFactConsumerForPty = (
    ptyId: string,
    remoteOutputPaused = false
  ): void => {
    if ((!session.mainSideEffectAuthority && !remoteOutputPaused) || session.disposed) {
      return
    }
    session.unregisterSideEffectFactConsumer?.()
    let decisionsAtSnapshotRequest = 0
    session.unregisterSideEffectFactConsumer = registerTerminalSideEffectFactConsumer({
      ptyId,
      getOwnerAgentType: session.getAuthoritativePaneAgent,
      callbacks: {
        onTitleChange: session.onTitleChange,
        onBell: session.onBell,
        onAgentBecameIdle: session.onAgentBecameIdle,
        onAgentBecameWorking: session.onAgentBecameWorking,
        onAgentExited: session.onAgentExited,
        onCommandFinished: session.handleCommandFinished,
        onForegroundChanged: () => session.agentCompletionCoordinator.observeForegroundChange(),
        onRuntimeInput: () => session.agentCompletionCoordinator.observeInputActivity(),
        onPrLink: (link) =>
          useAppStore
            .getState()
            .observeTerminalGitHubPullRequestLink(session.deps.worktreeId, link, {
              tabId: session.deps.tabId,
              paneKey: makePaneKey(session.deps.tabId, session.pane.leafId),
              ptyId: session.transport.getPtyId(),
              executionHostId: session.transport.getExecutionHostId?.() ?? undefined
            }),
        // Pane policy owns Command Code settling against the live row; main supplies scrape facts only.
        onCommandCodeWorking: session.seedCommandCodeOutputWorkingStatus,
        onCommandCodeDone: session.scheduleCommandCodeOutputDoneStatus,
        onMode2031Retired: session.handleMode2031RetiredFact,
        // Every registration follows a reattach/remount that wiped the pane's 2031 registry; bytes scanned since are newer.
        onMode2031Restore: () => {
          if (session.mode2031LiveDecisions === decisionsAtSnapshotRequest) {
            session.restoreMode2031Subscription(ptyId, true)
          }
        },
        ...(session.shouldOwnAgentStatusInRenderer
          ? { onAgentStatus: (payload) => session.handleRendererOwnedAgentStatus(payload) }
          : {}),
        // Gated panes never see the 2031 bytes; visible ones need the withdrawal to retire a snapshot restore that raced their scan.
        onMode2031Subscribe: session.handleMode2031SubscribeFact,
        onMode2031Unsubscribe: session.handleMode2031UnsubscribeFact
      },
      restoreTitleOnRegister: true
    })
    decisionsAtSnapshotRequest = session.mode2031LiveDecisions
  }
  session.dropSideEffectFactConsumer = (): void => {
    session.unregisterSideEffectFactConsumer?.()
    session.unregisterSideEffectFactConsumer = null
    session.remoteOutputFactConsumerPtyId = null
  }
}
