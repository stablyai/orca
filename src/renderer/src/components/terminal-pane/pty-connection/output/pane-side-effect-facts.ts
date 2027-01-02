import { captureNotificationTransportOwner } from '@/attention/notification-subject-owner'
import type { TerminalCommandRun } from '#shared/notifications/long-running-command'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { useAppStore } from '@/store'
import { notifyLongRunningCommandFinished } from '../../notifications/long-running-command-notification'
import { registerTerminalSideEffectFactConsumer } from '../../pty-transport/output/terminal-side-effect-facts-handler'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneTerminalEvents, PaneSessionBase } from '../pane-session-field-groups'
import type { CommandCodePaneStatus } from '../agent-identity/command-code-pane-status'
import type { PaneMode2031State } from '../emulation/pane-mode-2031-state'

export type PaneSideEffectFacts = {
  unregisterSideEffectFactConsumer: ((unregisterOptions?: { deferFlush?: boolean }) => void) | null
  registerSideEffectFactConsumerForPty: (ptyId: string, remoteOutputPaused?: boolean) => void
  dropSideEffectFactConsumer: () => void
}

type PaneSideEffectFactsSession = PaneSessionBase &
  PaneTerminalEvents &
  PaneSideEffectFacts &
  CommandCodePaneStatus &
  PaneMode2031State &
  Pick<
    ConnectPanePtySession,
    | 'mainSideEffectAuthority'
    | 'getAuthoritativePaneAgent'
    | 'commandInferredPaneAgent'
    | 'handleCommandFinished'
    | 'agentCompletionCoordinator'
    | 'hiddenDeliveryGateActive'
    | 'remoteOutputFactConsumerPtyId'
  >

export function bindPaneSideEffectFacts(session: PaneSideEffectFactsSession): void {
  // Main-authority facts replace byte parsers as the single policy consumer; title snapshots restore metadata without attention replay.
  session.unregisterSideEffectFactConsumer = null
  const notifyCommandFinished = (exitCode: number | null, run?: TerminalCommandRun): void =>
    notifyLongRunningCommandFinished(
      session.deps.worktreeId,
      {
        paneKey: session.cacheKey,
        ptyId: session.transport.getPtyId(),
        workspaceOwner: captureNotificationTransportOwner(session.transport)
      },
      exitCode,
      run,
      session.commandInferredPaneAgent
    )
  session.registerSideEffectFactConsumerForPty = (
    ptyId: string,
    remoteOutputPaused?: boolean
  ): void => {
    const readsBytes = !session.mainSideEffectAuthority && !remoteOutputPaused
    // A paired pane binds before it knows whether its output is paused.
    const undecided = remoteOutputPaused === undefined && isRemoteRuntimePtyId(ptyId)
    if (session.disposed || (readsBytes && undecided)) {
      return
    }
    session.unregisterSideEffectFactConsumer?.()
    if (readsBytes) {
      // Its own bytes miss what ran while it was hidden or closed; the host measured the whole run.
      session.unregisterSideEffectFactConsumer = registerTerminalSideEffectFactConsumer({
        ptyId,
        callbacks: { onCommandFinished: notifyCommandFinished }
      })
      return
    }
    session.unregisterSideEffectFactConsumer = registerTerminalSideEffectFactConsumer({
      ptyId,
      getOwnerAgentType: session.getAuthoritativePaneAgent,
      callbacks: {
        onTitleChange: session.onTitleChange,
        onBell: () => session.bellCompletionArbitration.noteBell(),
        onAgentBecameIdle: session.onAgentBecameIdle,
        onAgentBecameWorking: session.onAgentBecameWorking,
        onAgentExited: session.onAgentExited,
        onCommandFinished: (exitCode, run) => {
          notifyCommandFinished(exitCode, run)
          session.handleCommandFinished(exitCode)
        },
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
        onMode2031Restored: session.restoreMode2031Subscription,
        ...(session.shouldOwnAgentStatusInRenderer
          ? { onAgentStatus: (payload) => session.handleRendererOwnedAgentStatus(payload) }
          : {}),
        // Why: gated hidden panes never see the subscribe bytes; the fact
        // replaces the byte scan (and the old post-latch subscribe drop).
        ...(session.hiddenDeliveryGateActive || remoteOutputPaused
          ? {
              onMode2031Subscribe: session.handleHiddenMode2031SubscribeFact,
              onMode2031Unsubscribe: session.handleHiddenMode2031UnsubscribeFact
            }
          : {})
      },
      restoreTitleOnRegister: true
    })
  }
  session.dropSideEffectFactConsumer = (): void => {
    session.unregisterSideEffectFactConsumer?.()
    session.unregisterSideEffectFactConsumer = null
    session.remoteOutputFactConsumerPtyId = null
  }
}
