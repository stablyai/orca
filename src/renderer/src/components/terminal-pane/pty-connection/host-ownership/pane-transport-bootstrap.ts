import { useAppStore } from '@/store/index'
import { ambiguousWorkspaceOwnerMessage } from '@/lib/workspace/ownership/duplicate-paired-servers'
import { createIpcPtyTransport } from '../../pty-transport/ipc/pty-transport'
import { createRemoteRuntimePtyTransport } from '../../pty-transport/remote-runtime/remote-runtime-pty-transport'
import { toAgentLaunchPreferences } from '#shared/agent-launch/choices/agent-launch-preferences'
import { createUnresolvedOwnerPtyTransport } from '../../pty-transport/host-ownership/unresolved-owner-pty-transport'
import { recordTerminalTabParkedOnUnresolvedHost } from '@/components/terminal-pane/mounting/parked-terminal-host-hydration'
import {
  buildPaneTransportOptions,
  type PaneTransportOptionsSession
} from '../pane-transport-options'
import { createUnservedSshRowTransport } from './unserved-ssh-pane-connect'
import { createLegacyRelayBridgeTransport } from '../../pty-transport/legacy-relay/legacy-relay-bridge-transport'
import { legacyRelayBridgePtyIdForPane } from '@/store/terminals/pty/legacy-relay-bridge-panes'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneSessionBase } from '../pane-session-field-groups'
import type { PaneConnectionContext } from '../pane-connection-context'
import { takePaneStartedOnServer } from '@/runtime/hosted-terminals/creation/pane-started-on-server'
import { isTerminalInputTooLarge } from '#shared/terminal/input/terminal-input'
import { TERMINAL_PASTE_DIRECT_MAX_BYTES } from '../../input/paste/terminal-paste-limits'
import { splitAtWaitingPaste } from '../../pty-transport/input/pty-preconnect-input-buffer'
import { withEarlyPasteQueue } from '../../input/paste/early-paste-queue'
import { isHostSleptTerminal } from '../../pty-transport/remote-runtime/attachment/host-slept-terminals'
import { resolveTerminalInputHostPlatform } from '../../input/terminal-input-host-platform'
import { waitForTerminalOutputParsed } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { dropsBlockedPaste } from '../input/pty-input-forward'
import { installPanePredictiveEcho } from '../predictive-echo/pane-predictive-echo-controller'
import type { PtyTransport, IpcPtyTransportOptions } from '../../pty-transport/pty-transport-types'
import type { AgentLaunchPreferences } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'

export type PaneTransportBootstrap = {
  legacyRelayBridgePtyId: string | null
  terminalTheme: ManagedPane['terminal']['options']['theme']
  terminalColorQueryReplies: IpcPtyTransportOptions['terminalColorQueryReplies']
  agentLaunchPreferences: AgentLaunchPreferences | undefined
  transportOptions: IpcPtyTransportOptions
}

/** COMPAT(legacy-relay-bridge, revisit 2027-01-15): a pane an older Orca's relay still runs. */
function withLegacyRelayBridge(
  session: PaneSessionBase & Pick<ConnectPanePtySession, 'legacyRelayBridgePtyId'>,
  inner: PtyTransport
): PtyTransport {
  const leafId = session.deps.restoredLeafId ?? session.pane.leafId
  const ptyId = legacyRelayBridgePtyIdForPane({
    tabId: session.deps.tabId,
    leafId,
    boundPtyId:
      (leafId ? session.deps.restoredPtyIdByLeafId?.[leafId] : undefined) ??
      useAppStore
        .getState()
        .tabsByWorktree[session.deps.worktreeId]?.find((tab) => tab.id === session.deps.tabId)
        ?.ptyId
  })
  session.legacyRelayBridgePtyId = ptyId
  return ptyId ? createLegacyRelayBridgeTransport(ptyId, inner) : inner
}

type PaneTransportBootstrapSession = PaneTransportOptionsSession &
  PaneConnectionContext &
  Pick<
    ConnectPanePtySession,
    | 'dropsInput'
    | 'captureAgentPreReadyInput'
    | 'predictiveEcho'
    | 'replayWriteQueue'
    | 'requestRecoveryForUndeliverableInput'
  >

export function installPaneTransport(session: PaneTransportBootstrapSession): void {
  session.terminalTheme = session.pane.terminal.options.theme
  session.terminalColorQueryReplies = session.terminalTheme
    ? { foreground: session.terminalTheme.foreground, background: session.terminalTheme.background }
    : undefined
  const launchAgent = session.paneStartup?.launchAgent
  session.agentLaunchPreferences = launchAgent
    ? toAgentLaunchPreferences(session.paneStartup?.sessionOptions, launchAgent)
    : undefined
  session.transportOptions = buildPaneTransportOptions(session)
  const [typed, fromLastMount] = splitAtWaitingPaste(session.transportOptions.preconnectInput ?? [])
  if (fromLastMount.length > 0) {
    session.transportOptions.preconnectInput = typed
  }
  if (session.connectionOwnerHydrating) {
    // Register unresolved-host panes for repo-change remount so hydration cannot leave an inert blank terminal.
    recordTerminalTabParkedOnUnresolvedHost(session.deps.worktreeId, session.deps.tabId)
  }
  const transport =
    session.terminalOwnerUnresolved || session.connectionOwnerHydrating
      ? createUnresolvedOwnerPtyTransport(
          session.terminalOwnerUnresolved
            ? ambiguousWorkspaceOwnerMessage(useAppStore.getState(), session.deps.worktreeId)
            : 'Workspace host is still loading. Retry when the project finishes hydrating.'
        )
      : session.unservedSshTargetId
        ? createUnservedSshRowTransport(session, session.unservedSshTargetId)
        : session.runtimeEnvironmentId
          ? withLegacyRelayBridge(
              session,
              createRemoteRuntimePtyTransport(
                session.runtimeEnvironmentId,
                session.transportOptions
              )
            )
          : createIpcPtyTransport(session.transportOptions)
  session.transport = withEarlyPasteQueue(transport, {
    terminal: session.pane.terminal,
    isWindowsHost: () =>
      resolveTerminalInputHostPlatform({
        clientPlatform: getShortcutPlatform(),
        state: useAppStore.getState(),
        statuses: readRuntimeStatuses(),
        worktreeId: session.deps.worktreeId,
        transport
      }) === 'win32',
    // At a ready prompt too, a paste this large is written past the pane's checks.
    dropsPaste: (text) =>
      !isTerminalInputTooLarge(text, TERMINAL_PASTE_DIRECT_MAX_BYTES) &&
      dropsBlockedPaste(session, text),
    takeStartedOnServer: () => takePaneStartedOnServer(session.pane.leafId),
    whenOutputParsed: async () => {
      await session.replayWriteQueue
      await waitForTerminalOutputParsed(session.pane.terminal)
    },
    onRefused: () => session.requestRecoveryForUndeliverableInput(),
    onReplaced: () => session.transportOptions.onTypingDiscardedBeforeBind?.(),
    fromLastMount,
    // A paired pane's transport hands over no typed keys, and a paste without them is another command.
    keepForNextMount: session.runtimeEnvironmentId
      ? undefined
      : session.transportOptions.onPreconnectInput,
    // As the transport's own hold: startup work, such as an agent resume, must not get it.
    releasePreconnectInput: () => session.transportOptions.releasePreconnectInput?.() !== false,
    followsWake: (handle) =>
      session.transportOptions.releasePreconnectInput?.() === true &&
      isHostSleptTerminal(session.runtimeEnvironmentId ?? '', handle)
  })
  installPanePredictiveEcho(session)
}
