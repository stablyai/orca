import type {
  RuntimeCreateAgentSessionResult,
  RuntimeEnsureAgentSessionResult
} from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId
} from '#shared/workspace-layout/terminal-surface-id'
import { recordWebAgentSessionHandoff } from '@/runtime/hosted-terminals/creation/agent-launch/web-agent-session-handoff'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { refreshWebRuntimeSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/inventory/web-runtime-session-snapshot'
import { useAppStore } from '@/store/index'

/** A `disposition` means the host runs the agent itself; a plain terminal has none. */
export type CreatedSession =
  | RuntimeEnsureAgentSessionResult
  | RuntimeCreateAgentSessionResult
  | { terminal: RuntimeTerminalCreate; disposition?: undefined }

/** The host shows its agent in a tab of its own; this pane's tab gives way to it. */
export function handOffToHostTab(
  created: CreatedSession,
  environmentId: string,
  worktreeId: string,
  tabId: string | undefined
): void {
  const { terminal } = created
  if (created.disposition === undefined || !tabId || !terminal.tabId) {
    return
  }
  const handoff = {
    provisionalTabId: tabId,
    hostTabId: terminal.tabId,
    hostTerminalHandle: terminal.handle
  }
  recordWebAgentSessionHandoff({ environmentId, worktreeId, ...handoff })
  // Snapshot parity must not delay attachment to a terminal the host already created.
  void refreshWebRuntimeSessionTabsSnapshot(environmentId, worktreeId, {
    expectedEnvironmentPairingRevision: getRuntimeEnvironmentRevision(environmentId),
    acceptCurrentSnapshot: true,
    confirmAgentSessionHandoff: handoff
  })
}

/** Something else shows this terminal, so a pane that no longer wants it must leave it running. */
export function isShownElsewhere(
  created: CreatedSession,
  environmentId: string,
  worktreeId: string
): boolean {
  if (created.disposition !== undefined || created.terminal.isReattach === true) {
    // Structured launches are host-owned; provisional teardown cannot close their canonical terminal during reconciliation.
    return true
  }
  const scopedPtyId = toRemoteRuntimePtyId(created.terminal.handle, environmentId)
  return (useAppStore.getState().tabsByWorktree[worktreeId] ?? []).some(
    (tab) =>
      tab.ptyId === scopedPtyId ||
      (created.terminal.tabId !== undefined &&
        isWebTerminalSurfaceTabId(tab.id) &&
        toHostSessionTabId(tab.id) === created.terminal.tabId)
  )
}
