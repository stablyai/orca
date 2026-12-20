import type {
  PluginViewReply,
  PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { dispatchAppCommand } from '@/lib/app-commands/app-command-dispatch'
import { openBotHome, readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import { activateAndRevealFolderWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store'
import { flushRemovalPendingEdits } from '@/components/editor/save/flush/removal-unsaved-editor-files'
import { hasUnsavedEditorDraft } from '@/store/slices/editor/buffers/editor-draft-state'
import {
  afterPendingEntityTabs,
  afterPendingTabs,
  isPendingTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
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

export async function openWorkspaceFile(
  request: Extract<PluginViewRequest, { kind: 'open-file' }>
): Promise<PluginViewReply> {
  const { requestId, worktreeId, relativePath } = request
  const workspace = resolveWorkspace(worktreeId)
  if (!workspace) {
    return fail(requestId, 'workspace_not_found', `This window does not list ${worktreeId}.`)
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

const WINDOWS_ROOT_RE = /^[a-zA-Z]:[\\/]|^\\\\/
const WSL_UNC_RE = /^\\\\(?:wsl\.localhost|wsl\$)\\/i

function normalizeRelativePath(value: string): string {
  return value
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/\/+$/, '')
}

function normalizeFilePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '')
}

function isWindowsRoot(root: string): boolean {
  if (WSL_UNC_RE.test(root)) {
    return false
  }
  return WINDOWS_ROOT_RE.test(root) || (root.includes('\\') && !root.includes('/'))
}

function pathsMatch(left: string, right: string, caseInsensitive: boolean): boolean {
  return caseInsensitive ? left.toLowerCase() === right.toLowerCase() : left === right
}

function matchesCloseMode(fileMode: string, requested?: 'edit' | 'diff'): boolean {
  if (requested === 'diff') {
    return fileMode === 'diff'
  }
  if (requested === 'edit') {
    return fileMode === 'edit' || fileMode === 'markdown-preview'
  }
  return fileMode === 'edit' || fileMode === 'diff' || fileMode === 'markdown-preview'
}

export async function closeWorkspaceFile(
  request: Extract<PluginViewRequest, { kind: 'close-file' }>
): Promise<PluginViewReply> {
  const { requestId, worktreeId, relativePath, mode } = request
  const workspace = resolveWorkspace(worktreeId)
  if (!workspace) {
    return fail(requestId, 'workspace_not_found', `This window does not list ${worktreeId}.`)
  }
  const state = useAppStore.getState()
  const targetRelative = normalizeRelativePath(relativePath)
  const targetFilePath = normalizeFilePath(workspaceFilePath(workspace.root, targetRelative))
  const caseInsensitive = isWindowsRoot(workspace.root)
  const workspaceTabs = state.unifiedTabsByWorktree[workspace.id] ?? []
  const placedIds = new Set(workspaceTabs.map((tab) => tab.entityId))

  const matched = state.openFiles.filter((file) => {
    if (file.worktreeId !== workspace.id && !placedIds.has(file.id)) {
      return false
    }
    if (!matchesCloseMode(file.mode, mode)) {
      return false
    }
    return (
      pathsMatch(normalizeRelativePath(file.relativePath), targetRelative, caseInsensitive) ||
      pathsMatch(normalizeFilePath(file.filePath), targetFilePath, caseInsensitive)
    )
  })
  if (matched.length === 0) {
    return { requestId, ok: true, closed: false }
  }
  flushRemovalPendingEdits(
    state,
    matched.map((file) => file.id)
  )
  const latestState = useAppStore.getState()
  for (const file of matched) {
    if (hasUnsavedEditorDraft(latestState, file.id)) {
      return fail(requestId, 'unsaved_changes', 'Cannot close an editor tab with unsaved changes.')
    }
  }
  for (const file of matched) {
    if (workspaceTabs.some((tab) => tab.entityId === file.id && tab.isPinned)) {
      return fail(requestId, 'tab_pinned', 'Cannot close a pinned editor tab.')
    }
  }
  const matchedIds = new Set(matched.map((file) => file.id))
  const matchedTabs = workspaceTabs.filter((tab) => matchedIds.has(tab.entityId))
  const matchedTabIds = matchedTabs.map((tab) => tab.id)
  const matchedTabIdSet = new Set(matchedTabIds)
  const matchedEntityIdsWithTabs = new Set(matchedTabs.map((tab) => tab.entityId))
  const tablessFileIds = new Set(
    matched.filter((file) => !matchedEntityIdsWithTabs.has(file.id)).map((file) => file.id)
  )
  for (const file of matched) {
    useAppStore
      .getState()
      .closeFile(file.id, { placementWorkspaceId: workspace.id, preserveUnsavedDraft: true })
  }
  let anyRefusedOutcome = false
  for (let ids = matchedTabIds; ids.length > 0; ids = ids.filter(isPendingTab)) {
    const outcomes = await new Promise<(string | null)[]>((resolve) =>
      afterPendingTabs(ids, resolve)
    )
    if (outcomes.some((outcome) => outcome === null)) {
      anyRefusedOutcome = true
    }
  }
  const nextState = useAppStore.getState()
  const nextTabs = nextState.unifiedTabsByWorktree[workspace.id] ?? []
  const anyRefused =
    anyRefusedOutcome ||
    nextTabs.some((tab) => matchedTabIdSet.has(tab.id)) ||
    nextState.openFiles.some((file) => tablessFileIds.has(file.id))
  if (anyRefused) {
    return matched.some((file) => hasUnsavedEditorDraft(nextState, file.id))
      ? fail(requestId, 'unsaved_changes', 'Cannot close an editor tab with unsaved changes.')
      : fail(requestId, 'close_refused', 'The editor tab could not be closed.')
  }
  return { requestId, ok: true, closed: true }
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
