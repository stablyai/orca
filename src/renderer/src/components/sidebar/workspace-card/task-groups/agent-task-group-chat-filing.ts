import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { StructuredAgentLaunchSettlement } from '@/lib/agent-session/launch/continuation/structured-agent-launch-settlement'
import type { AgentTerminalLaunchCompletion } from '@/lib/agent-session/launch/structured-agent-session-launch-admission'
import { structuredAgentSessionTabId } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentTabLaunchOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-host-agents'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { canBrowseTaskGroupFolder } from './agent-task-group-workspace-key'
import {
  agentTaskGroupHostRow,
  selectWorkspaceAgentTaskGroups
} from '@/store/slices/ui/agent-task-group-source'
import { getWorkspacePath } from '@/components/terminal-pane/account-restart/detached/detached-pane-restart-spawn-context'
import { checkTaskGroupFolder } from './agent-task-group-folder'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  findFirstIndexedWorktree,
  findIndexedWorktreeOwner,
  findIndexedWorktreeOwnerForHost
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../../../shared/worktree/host-qualified-identity'

/** A host-published chat tab can trail its settlement; stop looking after this. */
const CHAT_TAB_WAIT_MS = 60_000

function chatTabIdFor(state: AppState, worktreeId: string, sessionId: string): string | null {
  const tab = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
    (candidate) => candidate.contentType === 'agent-session' && candidate.entityId === sessionId
  )
  return tab?.id ?? null
}

/**
 * Files what a task-group launch opened once it settles: a terminal by the tab it reported, and a
 * chat by its session. A chat row is addressed either by its tab's own id or, for a legacy slot
 * tab, by the id derived from its session, so both are filed. Nothing is guessed from other tabs.
 */
export function fileChatInTaskGroupWhenSettled(args: {
  settlement: Promise<StructuredAgentLaunchSettlement>
  worktreeId: string
  assign: (tabId: string) => void
  /** True once the user filed this tab under another group; settling must not undo that. */
  filedElsewhere: (tabId: string) => boolean
}): void {
  void args.settlement.then(
    (settled) => {
      if (settled.kind === 'terminal') {
        if (settled.tabId && !args.filedElsewhere(settled.tabId)) {
          args.assign(settled.tabId)
        }
        return
      }
      if (settled.kind !== 'structured' && settled.kind !== 'visibility-unknown') {
        return
      }
      const { sessionId } = settled
      const present = chatTabIdFor(useAppStore.getState(), args.worktreeId, sessionId)
      if (present && args.filedElsewhere(present)) {
        return
      }
      args.assign(structuredAgentSessionTabId(sessionId))
      if (present) {
        args.assign(present)
        return
      }
      const stop = (): void => {
        clearTimeout(timer)
        unsubscribe()
      }
      const unsubscribe = useAppStore.subscribe((state) => {
        const tabId = chatTabIdFor(state, args.worktreeId, sessionId)
        if (tabId) {
          stop()
          if (!args.filedElsewhere(tabId)) {
            args.assign(tabId)
          }
        }
      })
      const timer = setTimeout(stop, CHAT_TAB_WAIT_MS)
    },
    () => {}
  )
}

/**
 * A paired host reports the terminal tab it created for this launch; file exactly that tab, unless
 * the user filed it elsewhere while the completion waited on prompt delivery.
 */
function fileReportedHostTab(
  completion: Promise<AgentTerminalLaunchCompletion>,
  assign: (tabId: string) => void,
  filedElsewhere: (tabId: string) => boolean
): void {
  void completion.then(
    (done) => {
      if (done.outcome.status === 'created' && done.tabId && !filedElsewhere(done.tabId)) {
        assign(done.tabId)
      }
    },
    () => {}
  )
}

/**
 * The root of the workspace copy on this host. A git workspace's root comes only from this host's
 * row, since another host can list a workspace with the same id; without that row there is none.
 * With no host named, it is the row that names none, else the id's only owner, never its first row.
 */
export function taskGroupWorkspaceRoot(
  state: AppState,
  worktreeId: string,
  executionHostId: ExecutionHostId | undefined
): string | null {
  if (parseWorkspaceKey(worktreeId)?.type === 'folder') {
    return getWorkspacePath(state, worktreeId)
  }
  if (executionHostId) {
    return agentTaskGroupHostRow(state, worktreeId, executionHostId)?.path ?? null
  }
  const rows = selectWorktreesByRepo(state) ?? {}
  const row =
    findIndexedWorktreeOwnerForHost(rows, worktreeId, 'local') ??
    (findIndexedWorktreeOwner(rows, worktreeId) ? findFirstIndexedWorktree(rows, worktreeId) : null)
  return row?.path ?? null
}

/**
 * A group folder: a local chat runs there. A remote host's chat cannot be pinned to a folder, so
 * the agent opens in a terminal that starts there instead of a chat at the workspace root.
 * Why the root check: the dialog checks the folder, but a stored folder can come from another
 * device or outlive a moved workspace, so the launch checks it again and otherwise starts at the
 * workspace root, never outside the workspace.
 */
export function taskGroupFolderLaunchArgs(
  folderPath: string | undefined,
  executionHostId: ExecutionHostId | undefined,
  workspaceRoot: string | null
): { chatLaunchDirectory?: string; initialCwd?: string; requestedSurface?: 'terminal' } {
  if (!folderPath || checkTaskGroupFolder(workspaceRoot, folderPath).kind !== 'inside') {
    return {}
  }
  return canBrowseTaskGroupFolder(executionHostId)
    ? { chatLaunchDirectory: folderPath }
    : { initialCwd: folderPath, requestedSurface: 'terminal' }
}

/** Files a launched session under a task group: its tab now, a chat's tab once published. */
export function fileLaunchInTaskGroup(args: {
  outcome: AgentTabLaunchOutcome
  worktreeId: string
  workspaceKey: string
  groupId: string
}): void {
  const { outcome } = args
  if (!outcome || 'refused' in outcome) {
    return
  }
  const assign = (tabId: string): void =>
    useAppStore.getState().assignTabToAgentTaskGroup(args.workspaceKey, tabId, args.groupId)
  const filedElsewhere = (tabId: string): boolean => {
    const filed = selectWorkspaceAgentTaskGroups(
      useAppStore.getState(),
      getWorktreeIdFromHostIdentity(args.workspaceKey),
      getExecutionHostIdFromWorktreeHostIdentity(args.workspaceKey)
    )?.groupIdByTabId[tabId]
    return filed !== undefined && filed !== args.groupId
  }
  if (outcome.surface.kind !== 'host-published') {
    assign(outcome.surface.tabId)
  } else if (outcome.terminalCompletion) {
    fileReportedHostTab(outcome.terminalCompletion, assign, filedElsewhere)
  }
  // A launch that waits for its host reports the chat or terminal it opened through its settlement.
  if (outcome.structuredSettlement) {
    fileChatInTaskGroupWhenSettled({
      settlement: outcome.structuredSettlement,
      worktreeId: args.worktreeId,
      assign,
      filedElsewhere
    })
  }
}
