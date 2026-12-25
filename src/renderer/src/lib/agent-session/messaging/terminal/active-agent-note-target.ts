import type {
  RuntimeTerminalListResultWithoutPreview,
  RuntimeTerminalSummaryWithoutPreview
} from '../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { toHostSessionTabId } from '../../../../../../shared/workspace-layout/terminal-surface-id'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AppState } from '@/store/types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import type { TerminalLayoutSnapshot } from '../../../../../../shared/workspace-layout/terminal-tab-types'

const ACTIVE_AGENT_TERMINAL_LIST_LIMIT = 200

export type ActiveTerminalNoteTarget = {
  tabId: string
  leafId: string
}

export type ActiveTerminalNoteTargetState = {
  activeWorktreeId: AppState['activeWorktreeId']
  activeTabType: AppState['activeTabType']
  activeTabId: AppState['activeTabId']
  activeTabIdByWorktree: AppState['activeTabIdByWorktree']
  tabsByWorktree: Record<
    string,
    readonly { id: string; title?: string; launchAgent?: unknown }[] | undefined
  >
  ptyIdsByTabId?: Record<string, readonly string[] | undefined>
  terminalLayoutsByTabId: Record<
    string,
    | {
        activeLeafId: string | null
        root?: TerminalLayoutSnapshot['root']
        ptyIdsByLeafId?: Record<string, string | undefined>
      }
    | undefined
  >
  runtimePaneTitlesByTabId?: Record<string, Record<number, string> | undefined>
  agentStatusByPaneKey?: ReadonlyMap<string, AgentStatusEntry | undefined>
} & Pick<WorktreeRuntimeOwnerState, 'repos' | 'worktreesByRepo'>

export function getActiveTerminalNoteTarget(
  state: ActiveTerminalNoteTargetState,
  worktreeId: string
): ActiveTerminalNoteTarget | null {
  if (state.activeWorktreeId !== worktreeId) {
    return null
  }

  const tabId =
    state.activeTabType === 'terminal'
      ? (state.activeTabId ?? state.activeTabIdByWorktree[worktreeId])
      : state.activeTabIdByWorktree[worktreeId]
  if (!tabId || !(state.tabsByWorktree[worktreeId] ?? []).some((tab) => tab.id === tabId)) {
    return null
  }

  const leafId = state.terminalLayoutsByTabId[tabId]?.activeLeafId
  return leafId ? { tabId, leafId } : null
}

export async function findActiveRuntimeTerminal(
  runtimeTarget: RuntimeClientTarget,
  worktreeId: string,
  noteTarget: ActiveTerminalNoteTarget,
  timeoutMs: number,
  options: {
    signal?: AbortSignal
    expectedEnvironmentPairingRevision?: number
    beforeSend?: () => void
  } = {}
): Promise<RuntimeTerminalSummaryWithoutPreview | null> {
  const { terminals } = await callRuntimeRpc<RuntimeTerminalListResultWithoutPreview>(
    runtimeTarget,
    'terminal.list',
    // Why: worktree ids can look like branch names or paths; keep the lookup unambiguous.
    {
      worktree: toRuntimeWorktreeSelector(worktreeId),
      limit: ACTIVE_AGENT_TERMINAL_LIST_LIMIT,
      includeVisualLayouts: false,
      includePreview: false
    },
    { timeoutMs, ...options }
  )
  // Why: paired renderer tabs wrap the host id with `web-terminal-*`.
  const runtimeTabId = toHostSessionTabId(noteTarget.tabId)
  return (
    terminals.find(
      (terminal) => terminal.tabId === runtimeTabId && terminal.leafId === noteTarget.leafId
    ) ?? null
  )
}
