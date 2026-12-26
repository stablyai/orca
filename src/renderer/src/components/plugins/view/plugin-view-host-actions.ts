import type {
  PluginViewReply,
  PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { workerMaySelectCustomEditor } from '#shared/plugins/contributions/plugin-custom-editor-core-file-types'
import { dispatchAppCommand } from '@/lib/app-commands/app-command-dispatch'
import { openBotHome, readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { activateAndRevealFolderWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { hasEditorFrameFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import {
  collectActivePluginCustomEditors,
  useCustomEditorViewStore
} from '@/store/plugins/file-editors/plugin-custom-editors'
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
function resolveWorkspace(workspaceId: string): { id: string; root: string } | null {
  const state = useAppStore.getState()
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    const folder = selectFolderWorkspaces(state)?.find(
      (entry) => entry.id === scope.folderWorkspaceId
    )
    return folder ? { id: workspaceId, root: folder.folderPath } : null
  }
  const worktrees = selectWorktreesByRepo(state)
  const identity = workspaceId.startsWith('identity:') ? workspaceId.slice(9) : null
  const worktree = identity
    ? Object.values(worktrees)
        .flat()
        .find((entry) => entry.identity?.key === identity)
    : getIndexedWorktreeMap(worktrees).get(workspaceId)
  return worktree ? { id: worktree.id, root: worktree.path } : null
}

export async function pluginEditorOpened(worktreeId: string, fileId: string): Promise<boolean> {
  await new Promise<void>((resolve) => afterPendingEntityTabs(worktreeId, fileId, resolve))
  const tabs = useAppStore.getState().unifiedTabsByWorktree[worktreeId]
  return tabs?.some((tab) => tab.entityId === fileId) ?? false
}

function setInitialEditor(fileId: string, editorKey: string): void {
  const stop = subscribeAppStoreKeys(['openFiles'], () => {
    if (!useAppStore.getState().openFiles.some((file) => file.id === fileId)) {
      stop()
      const initialChoices = { ...useCustomEditorViewStore.getState().initialChoices }
      delete initialChoices[fileId]
      useCustomEditorViewStore.setState({ initialChoices })
    }
  })
  useCustomEditorViewStore.setState(({ initialChoices }) => ({
    initialChoices: { ...initialChoices, [fileId]: editorKey }
  }))
}

export async function openWorkspaceFile(
  request: Extract<PluginViewRequest, { kind: 'open-file' }>
): Promise<PluginViewReply> {
  const { requestId, worktreeId, relativePath } = request
  const workspace = resolveWorkspace(worktreeId)
  if (!workspace) {
    return fail(requestId, 'workspace_not_found', `This window does not list ${worktreeId}.`)
  }
  const filePath = workspaceFilePath(workspace.root, relativePath)
  const before = useAppStore.getState()
  let shownTabId: string | undefined
  const fileId = await before.openFile(
    {
      filePath,
      relativePath: relativePath.split(/[\\/]/).filter(Boolean).join('/'),
      worktreeId: workspace.id,
      language: detectLanguage(filePath),
      mode: 'edit'
    },
    { preview: false, requireSelectionForResult: !!request.editorKey },
    (shown) => {
      shownTabId = shown?.viewStateId
    }
  )
  if (!fileId || !(await pluginEditorOpened(workspace.id, fileId))) {
    return fail(requestId, 'editor_unavailable', 'The editor did not open.')
  }
  const { editorKey, editorDeadline } = request
  if (editorKey && !before.openFiles.some((file) => file.id === fileId)) {
    const state = useAppStore.getState()
    const tabs = state.unifiedTabsByWorktree[workspace.id]?.filter((tab) => tab.entityId === fileId)
    if (!shownTabId || !tabs?.some((tab) => tab.id === shownTabId)) {
      return fail(requestId, 'editor_unavailable', 'The requested editor tab did not open.')
    }
    const file = state.openFiles.find((entry) => entry.id === fileId)
    const views = useCustomEditorViewStore.getState()
    // Only seed a new view. Never replace an editing frame or a user's choice, even Source.
    if (
      file &&
      tabs.length === 1 &&
      views.choices[fileId] === undefined &&
      views.initialChoices[fileId] === undefined &&
      state.editorViewMode[fileId] !== 'changes' &&
      !hasEditorFrameFlush(state, fileId)
    ) {
      // Refresh may be waiting on this worker's activation.
      const editors = collectActivePluginCustomEditors(usePluginPanelsStore.getState().plugins)
      const editor = editors.find((entry) => entry.key === editorKey)
      if (!editor) {
        return fail(
          requestId,
          'editor_unavailable',
          'The requested editor is not available in this window.'
        )
      }
      if (!editorDeadline || Date.now() >= editorDeadline) {
        return fail(requestId, 'editor_unavailable', 'The editor request expired.')
      }
      if (workerMaySelectCustomEditor(file.filePath, editor)) {
        setInitialEditor(fileId, editorKey)
      }
    }
  }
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

// Rule: the raw built-in handler, never a wrapper that runs a plugin's replacement first, or a
// replacement that calls commands.run for Orca's own version would call itself.
export function runBuiltInAction(
  request: Extract<PluginViewRequest, { kind: 'run-action' }>
): PluginViewReply {
  return dispatchAppCommand(request.action, 'plugin-host')
    ? { requestId: request.requestId, ok: true }
    : fail(request.requestId, 'action_unavailable', `${request.action} cannot run in this view.`)
}
