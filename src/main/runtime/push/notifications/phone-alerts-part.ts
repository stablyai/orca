import { startUnrefTimeout } from '#shared/timers/unref-timeout'
import { HEADLESS_RUNTIME_WINDOW_ID } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { isTerminalPanePlaced } from '../../../pty/pane/terminal-pane-status-lifecycle'
import { onHostShutdown } from '../../../host/host-shutdown-state'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import type { PhoneAlerts, PhoneAlertsDeps } from './phone-alerts-contract'
import { TerminalAgentPhonePush } from './terminal-agent-phone-push'
import { isPhoneFinishSnoozed } from './thread-notification-snoozes'
import { readTerminalAgentWorkspaceLabels } from './terminal-agent-workspace-labels'

export class PhoneAlertsPart implements PhoneAlerts {
  readonly terminalAgentPhonePush: TerminalAgentPhonePush

  constructor(private readonly deps: PhoneAlertsDeps) {
    const { host, records, catalog, events, agents, bots } = deps
    this.terminalAgentPhonePush = new TerminalAgentPhonePush({
      isFinishSnoozed: (paneKey, news) =>
        !!host.store && isPhoneFinishSnoozed(host.store, paneKey, news),
      hasWindow: () => this.windowPushesPhones(),
      readNotificationSettings: () => host.store?.getSettings().notifications,
      readWorkspaceLabels: (worktreeId, paneKey) => this.readWorkspaceLabels(worktreeId, paneKey),
      isWorkspaceMuted: (worktreeId) => catalog.isWorkspaceNotificationMuted(worktreeId),
      readBotWorkspacePlace: (id, hostId) => bots.readBotWorkspacePlace(id, hostId),
      readOrchestration: (paneKey) => agents.getAgentStatusOrchestrationContextForPaneKey(paneKey),
      isPanePlaced: (row) =>
        isTerminalPanePlaced(host.store ?? undefined, row) ??
        records.getPtyRecordForPaneKey(row.paneKey) !== null,
      readTerminalTitle: (paneKey) => {
        const pty = records.getPtyRecordForPaneKey(paneKey)
        return pty?.titleDisplayClear?.title ?? pty?.lastOscTitle ?? null
      },
      readHookRow: (paneKey) => {
        const row = agents.agentTransitions.latestRow(paneKey)
        return row && agents.agentTransitions.withLimitSwitch(row)
      },
      translate: (key, fallback) =>
        getRuntimeDesktopSurface().translateNotification?.(key, fallback) ?? fallback,
      dispatch: (event) => events.mobileNotifications.dispatch(event),
      onClientEvent: (listener, options) => events.clientEvents.on(listener, options),
      setTimer: startUnrefTimeout,
      onHostStop: onHostShutdown,
      now: Date.now
    })
  }

  private windowPushesPhones(): boolean {
    const { authoritativeWindowId, rendererGraphEpoch } = this.deps.window
    // Pending desktop windows seed missed state without announcing it; do not duplicate their phone pushes.
    return authoritativeWindowId === null
      ? rendererGraphEpoch === 0
      : authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID
  }

  private readWorkspaceLabels(worktreeId: string, paneKey: string) {
    const { host, records, catalog, agents } = this.deps
    const tabId = parsePaneKey(paneKey)?.tabId
    const fallback =
      (tabId ? records.windowTabs.get(tabId)?.title?.trim() : undefined) ||
      agents.agentTransitions.latestRow(paneKey)?.agentType ||
      'workspace'
    const listed = catalog.resolvedWorktrees.peek()?.worktrees
    return readTerminalAgentWorkspaceLabels(host.store, listed, worktreeId, fallback)
  }
}
