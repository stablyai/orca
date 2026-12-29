import type {
  PluginViewReply,
  PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { dispatchAppCommand } from '@/lib/app-commands/app-command-dispatch'
import { openBotHome, readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import {
  activateAndRevealFolderWorkspaceWithOutcome,
  activateAndRevealWorktree
} from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store'
import type { Worktree } from '#shared/worktree/types'
import { afterPendingEntityTabs } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import { canonicalWorktreeIdentity } from '#shared/worktree/identity'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'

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

const WSL_HOST_NOT_RUNNING = 'That WSL host is not running; open the workspace in Orca to start it.'

/** A plugin never starts a distro: its workspace opens only while the host is connected. */
function isOnStoppedWslHost(hostId: ExecutionHostId | null | undefined): boolean {
  const host = parseExecutionHostId(hostId)
  const { runtimeEnvironments, wslHostStatuses } = useAppStore.getState()
  return (
    host?.kind === 'runtime' &&
    runtimeEnvironments.some(
      (entry) => entry.id === host.environmentId && isWslHostRuntimeEnvironment(entry)
    ) &&
    wslHostStatuses[host.environmentId]?.state !== 'ready'
  )
}

/** The key `workspace.list` names a WSL host's row by; the row's own key calls that host `local`. */
function wslIdentityKey(entry: Worktree): string | null {
  return entry.instanceId && entry.hostId && parseExecutionHostId(entry.hostId)?.kind === 'runtime'
    ? canonicalWorktreeIdentity({
        worktreeId: entry.id,
        executionHostId: entry.hostId,
        instanceId: entry.instanceId
      })
    : null
}

/** A `workspace.list` id (a worktree id, its host-naming `identity:` key, or a folder key) as
 *  this window's workspace id and folder path. */
function resolveWorkspace(
  workspaceId: string
): { id: string; root: string; hostId?: ExecutionHostId | null } | null {
  const state = useAppStore.getState()
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    const folder = selectFolderWorkspaces(state)?.find(
      (entry) => entry.id === scope.folderWorkspaceId
    )
    return folder
      ? { id: workspaceId, root: folder.folderPath, hostId: folder.executionHostId }
      : null
  }
  const worktrees = selectWorktreesByRepo(state)
  const identity = workspaceId.startsWith('identity:') ? workspaceId.slice(9) : null
  const worktree = identity
    ? Object.values(worktrees)
        .flat()
        .find((entry) => entry.identity?.key === identity || wslIdentityKey(entry) === identity)
    : getIndexedWorktreeMap(worktrees).get(workspaceId)
  return worktree ? { id: worktree.id, root: worktree.path, hostId: worktree.hostId } : null
}

export async function pluginEditorOpened(worktreeId: string, fileId: string): Promise<boolean> {
  await new Promise<void>((resolve) => afterPendingEntityTabs(worktreeId, fileId, resolve))
  const tabs = useAppStore.getState().unifiedTabsByWorktree[worktreeId]
  return tabs?.some((tab) => tab.entityId === fileId) ?? false
}

export async function openWorkspaceFile(
  request: Extract<PluginViewRequest, { kind: 'open-file' }>
): Promise<PluginViewReply> {
  const { requestId, worktreeId, relativePath } = request
  const workspace = resolveWorkspace(worktreeId)
  if (!workspace) {
    return fail(requestId, 'workspace_not_found', `This window does not list ${worktreeId}.`)
  }
  if (isOnStoppedWslHost(workspace.hostId)) {
    return fail(requestId, 'action_failed', WSL_HOST_NOT_RUNNING)
  }
  const filePath = workspaceFilePath(workspace.root, relativePath)
  const fileId = await useAppStore.getState().openFile(
    {
      filePath,
      relativePath: relativePath.split(/[\\/]/).filter(Boolean).join('/'),
      worktreeId: workspace.id,
      language: detectLanguage(filePath),
      mode: 'edit'
    },
    { preview: false }
  )
  return fileId && (await pluginEditorOpened(workspace.id, fileId))
    ? { requestId, ok: true }
    : fail(requestId, 'editor_unavailable', 'The editor did not open.')
}

/** `workspace.open` of a folder workspace: the runtime activates Git worktrees only. */
export function openFolderWorkspace(
  request: Extract<PluginViewRequest, { kind: 'open-folder-workspace' }>
): PluginViewReply {
  const { requestId, folderWorkspaceId } = request
  const state = useAppStore.getState()
  const listed = selectFolderWorkspaces(state)?.find((folder) => folder.id === folderWorkspaceId)
  if (!listed) {
    return fail(requestId, 'workspace_not_found', `This window does not list that folder.`)
  }
  if (isOnStoppedWslHost(listed.executionHostId)) {
    return fail(requestId, 'action_failed', WSL_HOST_NOT_RUNNING)
  }
  // A bot's Home opens as the bot's page, whose Home chat is its surface, never a seeded terminal.
  const bot = readBotsEnabled()
    ? findBotByWorkspace(readBots(), folderWorkspaceKey(folderWorkspaceId))
    : null
  if (bot) {
    return openBotHome(bot)
      ? { requestId, ok: true }
      : fail(requestId, 'action_failed', `Orca cannot open that agent's Home.`)
  }
  // Why: the sidebar's entry point, so the folder joins back/forward history like a click does.
  const outcome = activateAndRevealFolderWorkspaceWithOutcome(folderWorkspaceId)
  if ('refused' in outcome) {
    return outcome.refused.reason === 'path-blocked'
      ? fail(requestId, 'action_failed', `Orca cannot open that folder's path.`)
      : fail(requestId, 'workspace_not_found', `This window does not list that folder.`)
  }
  return { requestId, ok: true }
}

/** `workspace.open` of a WSL host's workspace, which the runtime does not list. */
export function openWslHostWorkspace(
  request: Extract<PluginViewRequest, { kind: 'open-wsl-host-workspace' }>
): PluginViewReply {
  const { requestId, workspaceId } = request
  const workspace = resolveWorkspace(workspaceId)
  if (!workspace) {
    return fail(requestId, 'workspace_not_found', `This window does not list ${workspaceId}.`)
  }
  if (isOnStoppedWslHost(workspace.hostId)) {
    return fail(requestId, 'action_failed', WSL_HOST_NOT_RUNNING)
  }
  const activated = activateAndRevealWorktree(workspace.id, {
    navigationIntent: 'user-open',
    showWorkspaceList: true,
    revealInSidebar: false,
    ...(workspace.hostId ? { executionHostId: workspace.hostId } : {})
  })
  return activated === false
    ? fail(requestId, 'action_failed', 'Orca cannot open that workspace.')
    : { requestId, ok: true }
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
