import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store/index'
import { openNewTerminalTabInWorkspace } from '@/store/terminals/tabs/creation/terminal-active-workspace-creation'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { openDocumentInFloatingWorkspace } from './open-document-in-floating-workspace'
import { floatingWorkspaceHostExecutionFacts } from './floating-workspace-host-terminal'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { ownWorkspaceValues } from '@/lib/workspace/ownership/own-workspace-entries'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { hasClosedTerminalTabRecord } from '../../../../../shared/workspace-layout/terminal-surfaces/closed-terminal-tab-tombstones'
import type { RuntimeTerminalSummaryWithoutPreview } from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

const focusedFloatingGroupId = (): string | undefined =>
  useAppStore.getState().activeGroupIdByWorktree[FLOATING_TERMINAL_WORKTREE_ID]

/** Floating creation goes through the shared workspace commands in the focused floating group; an empty
 *  panel has none, so the floating ID stands in for it. */
export const floatingTerminalCreateActions = {
  createFloatingTerminalTab: (): void => {
    void openNewTerminalTabInWorkspace(
      useAppStore.getState,
      FLOATING_TERMINAL_WORKTREE_ID,
      focusedFloatingGroupId()
    )
  },
  createFloatingTerminalTabOnHost: (hostId: ExecutionHostId, groupId?: string): void => {
    const executionFacts = floatingWorkspaceHostExecutionFacts(readRuntimeStatuses(), hostId)
    void openNewTerminalTabInWorkspace(
      useAppStore.getState,
      FLOATING_TERMINAL_WORKTREE_ID,
      groupId ?? focusedFloatingGroupId(),
      executionFacts ? { executionFacts } : {}
    )
  },
  /** Opens a tab on a terminal already running in a paired server's floating workspace. */
  openFloatingTerminalRunningOnHost: (
    hostId: ExecutionHostId,
    terminal: Pick<RuntimeTerminalSummaryWithoutPreview, 'handle' | 'tabId' | 'leafId'>,
    groupId?: string
  ): void => {
    const host = parseExecutionHostId(hostId)
    const executionFacts = floatingWorkspaceHostExecutionFacts(readRuntimeStatuses(), hostId)
    if (host?.kind !== 'runtime' || !executionFacts) {
      return
    }
    const state = useAppStore.getState()
    // Why: the server finds a pane again by its own tab id; one this window holds or closed cannot be taken.
    const tabIdTaken =
      hasClosedTerminalTabRecord(state.closedTerminalTabTombstonesByTabId, terminal.tabId) ||
      ownWorkspaceValues(state.tabsByWorktree).some((tabs) =>
        tabs.some((tab) => tab.id === terminal.tabId)
      )
    void openNewTerminalTabInWorkspace(
      useAppStore.getState,
      FLOATING_TERMINAL_WORKTREE_ID,
      groupId ?? focusedFloatingGroupId(),
      {
        executionFacts,
        live: {
          initialPtyId: toRemoteRuntimePtyId(terminal.handle, host.environmentId),
          initialLeafId: terminal.leafId,
          ...(tabIdTaken ? {} : { id: terminal.tabId })
        }
      }
    )
  },
  /** The new agent tab's id, or null when the launch was refused or cancelled. */
  launchFloatingAgentOnHost: (
    agent: TuiAgent,
    hostId: ExecutionHostId,
    groupId?: string
  ): string | null => {
    const targetGroupId = groupId ?? focusedFloatingGroupId()
    const result = launchAgentInNewTabWithOutcome({
      requestId: createBrowserUuid(),
      agent,
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      workspaceExecutionHostId: hostId,
      // Why: a paired server refuses chats in its floating workspace, so only a terminal starts.
      requestedSurface: 'terminal',
      ...(targetGroupId ? { groupId: targetGroupId } : {}),
      launchSource: 'tab_bar_quick_launch'
    })
    return result && !('refused' in result) && result.surface.kind === 'local-terminal'
      ? result.surface.tabId
      : null
  },
  createFloatingBrowserTab: (): void => {
    void useAppStore
      .getState()
      .openNewBrowserTabInActiveWorkspace(focusedFloatingGroupId() ?? FLOATING_TERMINAL_WORKTREE_ID)
      .catch((error) => {
        toast.error(errorMessage(error))
      })
  },
  createFloatingMarkdownTab: (): void => {
    void useAppStore
      .getState()
      .openNewMarkdownInActiveWorkspace(focusedFloatingGroupId() ?? FLOATING_TERMINAL_WORKTREE_ID)
  },
  openFloatingMarkdownTab: (groupId?: string): void => {
    void (async () => {
      try {
        const document = await window.api.app.pickFloatingMarkdownDocument()
        if (document) {
          openDocumentInFloatingWorkspace(useAppStore.getState().openFile, document, {
            targetGroupId: groupId ?? focusedFloatingGroupId()
          })
        }
      } catch (error) {
        toast.error(
          extractIpcErrorMessage(
            error,
            translate(
              'components.toastFallbacks.markdownOpenFailed',
              'Failed to open markdown file.'
            )
          )
        )
      }
    })()
  }
}
