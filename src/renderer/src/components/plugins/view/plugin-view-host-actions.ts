import type {
  PluginViewReply,
  PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { dispatchAppCommand } from '@/lib/app-commands/app-command-dispatch'
import { useAppStore } from '@/store'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { worktreeOwnerHostIds } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { isExecutionHostForWorktree } from '@/lib/workspace/ownership/qualified-worktree-execution-owner'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForTab
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import { collectLayoutLeafIdsInOrder } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { selectOpenSessionTarget } from '../../../../../shared/plugins/workers/plugin-open-session-target'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { activateStructuredAgentSessionById } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { activateWorktreeAgentPane } from '@/components/sidebar/workspace-card/activity/use-worktree-agent-activation'

/** A plugin worker's `editor.open` and `commands.run`, run in this window. */

const fail = (requestId: string, code: string, message: string): PluginViewReply => ({
  requestId,
  ok: false,
  code,
  message
})

/** The workspace path and a relative one joined with the workspace's own separator. */
function workspaceFilePath(worktreePath: string, relativePath: string): string {
  const separator = worktreePath.includes('\\') && !worktreePath.includes('/') ? '\\' : '/'
  const parts = relativePath.split(/[\\/]/).filter((part) => part !== '' && part !== '.')
  return [worktreePath.replace(/[\\/]+$/, ''), ...parts].join(separator)
}

/** A `workspace.list` id (a worktree id, its host-naming `identity:` key, or a folder key) as
 *  this window's workspace id and folder path. */
function resolveWorkspace(workspaceId: string): {
  id: string
  root: string
  executionHostId: ExecutionHostId
  allowedHostIds: readonly ExecutionHostId[]
} | null {
  const state = useAppStore.getState()
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    const folder = selectFolderWorkspaces(state)?.find(
      (entry) => entry.id === scope.folderWorkspaceId
    )
    if (!folder) {
      return null
    }
    const executionHostId = getFolderWorkspaceHostId(folder, state.projectGroups)
    return {
      id: workspaceId,
      root: folder.folderPath,
      executionHostId,
      allowedHostIds: [executionHostId]
    }
  }
  const worktrees = selectWorktreesByRepo(state)
  const identity = workspaceId.startsWith('identity:') ? workspaceId.slice(9) : null
  const rows = Object.values(worktrees).flat()
  const worktree = identity
    ? rows.find((entry) => entry.identity?.key === identity)
    : rows.filter((entry) => entry.id === workspaceId).length === 1
      ? getIndexedWorktreeMap(worktrees).get(workspaceId)
      : null
  if (!worktree) {
    return null
  }
  const allowedHostIds = worktreeOwnerHostIds(worktree)
  const executionHostId = worktree.identity?.executionHostId ?? allowedHostIds[0]
  return { id: worktree.id, root: worktree.path, executionHostId, allowedHostIds }
}

export function openWorkspaceFile(
  request: Extract<PluginViewRequest, { kind: 'open-file' }>
): PluginViewReply {
  const { requestId, worktreeId, relativePath } = request
  const workspace = resolveWorkspace(worktreeId)
  if (!workspace) {
    return fail(requestId, 'workspace_not_found', `This window does not list ${worktreeId}.`)
  }
  const filePath = workspaceFilePath(workspace.root, relativePath)
  useAppStore.getState().openFile(
    {
      filePath,
      relativePath: relativePath.split(/[\\/]/).filter(Boolean).join('/'),
      worktreeId: workspace.id,
      language: detectLanguage(filePath),
      mode: 'edit'
    },
    { preview: false }
  )
  return { requestId, ok: true }
}

/** `workspace.open` of a folder workspace: the runtime activates Git worktrees only. */
export function openFolderWorkspace(
  request: Extract<PluginViewRequest, { kind: 'open-folder-workspace' }>
): PluginViewReply {
  const { requestId, folderWorkspaceId } = request
  const state = useAppStore.getState()
  if (!selectFolderWorkspaces(state)?.some((folder) => folder.id === folderWorkspaceId)) {
    return fail(requestId, 'workspace_not_found', `This window does not list that folder.`)
  }
  state.setActiveFolderWorkspace(folderWorkspaceId)
  return { requestId, ok: true }
}

export function focusOpenAgentSession(
  request: Extract<PluginViewRequest, { kind: 'focus-open-agent-session' }>
): PluginViewReply {
  const { requestId, workspaceId, orcaSessionId } = request
  const workspace = resolveWorkspace(workspaceId)
  if (!workspace) {
    return fail(requestId, 'workspace_not_found', 'This window does not list that workspace.')
  }
  const state = useAppStore.getState()
  const target = selectOpenSessionTarget(
    {
      tabs: state.unifiedTabsByWorktree[workspace.id] ?? [],
      statuses: [...state.agentStatusByPaneKey.values()],
      leafIdsByTabId: Object.fromEntries(
        (state.unifiedTabsByWorktree[workspace.id] ?? [])
          .filter((tab) => tab.contentType === 'terminal')
          .map((tab) => [
            tab.id,
            collectLayoutLeafIdsInOrder(state.terminalLayoutsByTabId[tab.id]?.root)
          ])
      )
    },
    workspace.id,
    orcaSessionId,
    workspace.allowedHostIds
  )
  if (!target) {
    return fail(requestId, 'action_unavailable', 'That session has no open tab in this window.')
  }
  if (target.kind === 'chat') {
    const tab = state.unifiedTabsByWorktree[workspace.id]?.find(
      (entry) => entry.id === target.tabId
    )
    const owner = tab && structuredAgentSessionOwnerForTab(state, tab)
    const chatTarget = tab && structuredAgentSessionTargetForTab(state, tab)
    if (
      !owner ||
      !chatTarget ||
      !isExecutionHostForWorktree(state, workspace.id, workspace.executionHostId, owner)
    ) {
      return fail(requestId, 'action_unavailable', 'That chat tab belongs to another host.')
    }
    if (
      activateAndRevealWorkspace(workspace.id, {
        executionHostId: workspace.executionHostId,
        focusExistingTabOnly: true,
        notifyHostRuntime: false
      }) === false ||
      !activateStructuredAgentSessionById({
        worktreeId: workspace.id,
        sessionId: orcaSessionId,
        target: chatTarget,
        notifyOwner: false
      })
    ) {
      return fail(requestId, 'action_unavailable', 'That chat tab is no longer open.')
    }
  } else {
    if (
      !activateWorktreeAgentPane(
        workspace.id,
        target.tabId,
        target.paneKey,
        workspace.executionHostId,
        { revealInSidebar: true, focusExistingTabOnly: true }
      )
    ) {
      return fail(requestId, 'action_unavailable', 'That terminal pane is no longer open.')
    }
  }
  return { requestId, ok: true }
}

// Rule: the raw built-in handler, never a wrapper that runs a plugin's replacement first, or a
// replacement that calls commands.run for Orca's own version would call itself.
export function runBuiltInAction(
  request: Extract<PluginViewRequest, { kind: 'run-action' }>
): PluginViewReply {
  return dispatchAppCommand(request.action, 'plugin-host')
    ? { requestId: request.requestId, ok: true }
    : fail(request.requestId, 'action_unavailable', `${request.action} cannot run in this view.`)
}
