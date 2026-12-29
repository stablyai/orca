import type { TerminalSurfaceCloseTarget } from '#shared/workspace-layout/terminal-surfaces/terminal-surface-close-target'
import { closeLeafOrTab } from '../../../persistence/terminal-topology/terminal-topology-commit'
import { isTerminalTabPinnedInSession } from '../../session-tabs/terminal-retirement/paired-host-terminal-close'
import {
  captureTerminalCloseRequest,
  type RendererTerminalClose,
  type TerminalSurfaceCloseOptions
} from '../../terminal/surface/terminal-surface-close'
import { captureAcknowledgedTerminalTabRetirement } from '../../terminal/surface/workspace-session-terminal-tab-retirement-identity'
import type { SessionTabClosingDeps } from './session-tab-closing-contract'

/** Whether the tab a close was asked for is still the one there, and still saved. */
export type AcknowledgedTabRetirement = ReturnType<typeof captureAcknowledgedTerminalTabRetirement>

/** Removes closed tabs and panes from the saved session that holds them, durably, before anyone publishes or kills. */
export class SavedTerminalClose {
  constructor(
    private readonly deps: Pick<
      SessionTabClosingDeps,
      'host' | 'records' | 'sessions' | 'tabs' | 'stops'
    >
  ) {}

  /** Returns the terminals the closed tab held. */
  async close(
    worktreeId: string,
    target: TerminalSurfaceCloseTarget,
    options: TerminalSurfaceCloseOptions = {},
    guard?: { canClose: () => boolean; onClosed?: () => void }
  ): Promise<string[]> {
    const { host, sessions, stops } = this.deps
    const { store } = host
    if (!store) {
      throw new Error('workspace_session_unavailable')
    }
    // Already-removed layout tabs have no newer owner to protect; refusing would strand them.
    const acknowledged =
      target.kind === 'tab' && !options.closedByLayoutOwner
        ? this.captureTabRetirement(worktreeId, target.tabId)
        : null
    const closingLeafIds = stops().coordinatorPanes.leafIdsClosedBy(worktreeId, target)
    const hostIds = () => sessions.sessionHostIdsOfTab(worktreeId, target.tabId)
    const sessionReads = {
      getWorkspaceSession: (hostId: ReturnType<typeof hostIds>[number]) =>
        store.getWorkspaceSession(hostId)
    }
    let closedPtyIds: string[] = []
    let ran = false
    let refusal: Error | undefined
    try {
      refusal = await store.runDurableMutation(
        closeLeafOrTab({
          worktreeId,
          target,
          options: {
            ...options,
            equalize:
              target.kind === 'pane' &&
              (options.equalize ?? store.getSettings().terminalEqualizeSplits !== false)
          },
          ...captureTerminalCloseRequest(
            worktreeId,
            target,
            hostIds(),
            sessionReads,
            acknowledged !== null
          ),
          ownerMatches: () =>
            (!guard || guard.canClose()) && (!acknowledged || acknowledged().matches),
          hostIds,
          getSession: sessionReads.getWorkspaceSession,
          setSession: (session, hostId) =>
            store.parts.sessionSnapshots.setWorkspaceSession(session, hostId),
          onClosed: (ptyIds) => {
            ran = true
            closedPtyIds = ptyIds
            guard?.onClosed?.()
          }
        })
      )
    } catch (error) {
      console.error('[runtime] failed to persist terminal close:', error)
      // Nobody asked for this close, and its guards never ran: keep the tab.
      if (options.autoCloseSetup && !ran) {
        throw new Error('setup_tab_kept')
      }
    }
    if (refusal) {
      throw refusal
    }
    stops().coordinatorPanes.retireClosedPanes(worktreeId, target.tabId, closingLeafIds)
    return closedPtyIds
  }

  /** The desktop renderer's close intent: it already guarded, removed and killed; this only reports. */
  async closeForRenderer({ worktreeId, target, reason }: RendererTerminalClose): Promise<void> {
    const options = { allowMissing: true, force: true, closedByLayoutOwner: true, reason }
    await this.close(worktreeId, target, options)
  }

  captureTabRetirement(worktreeId: string, tabId: string): AcknowledgedTabRetirement {
    const { host, records, sessions, tabs } = this.deps
    const originalHostId = sessions.sessionHostIdOfTab(worktreeId, tabId)
    return captureAcknowledgedTerminalTabRetirement(worktreeId, tabId, () => {
      const currentHostId = sessions.sessionHostIdOfTab(worktreeId, tabId)
      const currentSession = host.store?.getWorkspaceSession(currentHostId)
      // Emptying the last tab may reroute the worktree to its catalog host.
      const hostId = currentSession?.tabsByWorktree[worktreeId]?.some((tab) => tab.id === tabId)
        ? currentHostId
        : originalHostId
      return {
        hostId,
        session: host.store?.getWorkspaceSession(hostId) ?? null,
        snapshot: tabs.mobileSessionTabsByWorktree.get(worktreeId),
        incarnationOf: (ptyId) => records.ptysById.get(ptyId)?.incarnationId
      }
    })
  }

  isTabPinned(worktreeId: string, tabId: string): boolean {
    const { host, sessions } = this.deps
    return sessions.sessionHostIdsOfTab(worktreeId, tabId).some((hostId) =>
      isTerminalTabPinnedInSession(host.store?.getWorkspaceSession(hostId), {
        worktreeId,
        tabId
      })
    )
  }
}
