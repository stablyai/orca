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
import { gitGraphScope } from '@/lib/source-control/graph/git-graph-tab'
import { captureWorktreeOperationGenerationGuard } from '@/lib/workspace/ownership/worktree-operation-generation'
import { getRuntimeGitCommitCompare } from '@/runtime/source-control/git/runtime-git-diff-client'
import { isWindowsAbsolutePathLike } from '../../../../../shared/file-access/cross-platform-path'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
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

function pluginRelativePathParts(path: string): string[] {
  return path.split(/[\\/]/).filter((part) => part !== '' && part !== '.')
}

/** The workspace path and a relative one joined with the workspace's own separator. */
function workspaceFilePath(worktreePath: string, relativePath: string): string {
  const separator = worktreePath.includes('\\') && !worktreePath.includes('/') ? '\\' : '/'
  const parts = pluginRelativePathParts(relativePath)
  return [worktreePath.replace(/[\\/]+$/, ''), ...parts].join(separator)
}

/** A `workspace.list` id (a worktree id, its host-naming `identity:` key, or a folder key) as
 *  this window's workspace id and folder path. */
function resolveWorkspace(
  workspaceId: string
): { id: string; root: string; hostId?: ExecutionHostId } | null {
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
  return worktree
    ? {
        id: worktree.id,
        root: worktree.path,
        hostId: worktree.identity?.executionHostId ?? worktree.hostId
      }
    : null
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

function gitRootKey(path: string): string {
  // Git for Windows and the workspace catalog can spell the same drive and separators differently.
  return isWindowsAbsolutePathLike(path)
    ? path.replaceAll('\\', '/').replace(/^[a-z]:/, (drive) => drive.toUpperCase())
    : path
}

export async function openWorkspaceCommitDiff(
  request: Extract<PluginViewRequest, { kind: 'open-commit-diff' }>
): Promise<PluginViewReply> {
  const { requestId, workspaceId, repoRoot, commitId, path, deadlineAt } = request
  const workspace = resolveWorkspace(workspaceId)
  if (!workspace) {
    return fail(requestId, 'workspace_not_found', 'This window does not list that workspace.')
  }
  const scope = gitGraphScope(workspace.id, useAppStore.getState(), workspace.hostId)
  if (!scope || gitRootKey(repoRoot) !== gitRootKey(scope.worktree.path)) {
    return fail(requestId, 'action_unavailable', 'The Git root does not match the workspace.')
  }

  const { worktree, route, target, connectionId } = scope
  const guard = captureWorktreeOperationGenerationGuard(
    useAppStore.getState,
    worktree.id,
    route,
    () => new Error('The workspace changed while loading the commit diff.'),
    () => gitGraphScope(worktree.id, useAppStore.getState(), workspace.hostId)?.route ?? null
  )
  const { summary, entries, subject, message } = await getRuntimeGitCommitCompare(
    {
      worktreeId: worktree.id,
      worktreePath: worktree.path,
      target,
      connectionId: connectionId ?? undefined
    },
    commitId
  )
  guard.assertCurrent()
  if (deadlineAt !== undefined && Date.now() >= deadlineAt) {
    return fail(requestId, 'action_unavailable', 'The commit diff request timed out.')
  }
  if (summary.status !== 'ready' || summary.commitOid !== commitId.toLowerCase()) {
    return fail(
      requestId,
      'commit_unavailable',
      summary.errorMessage ?? 'Commit could not be read.'
    )
  }

  const state = useAppStore.getState()
  const options = {
    runtimeEnvironmentId: route.runtimeEnvironmentId,
    executionHostId: route.executionHostId ?? undefined
  }
  if (path === undefined) {
    state.openCommitAllDiffs(
      worktree.id,
      worktree.path,
      summary,
      entries,
      subject,
      message,
      options
    )
  } else {
    const gitPath = pluginRelativePathParts(path).join('/')
    // A backslash can be a literal filename character on POSIX.
    const entry =
      entries.find((candidate) => candidate.path === path) ??
      entries.find((candidate) => candidate.path === gitPath)
    if (!entry) {
      return fail(
        requestId,
        'path_not_changed',
        'That file is not among the changes in this commit.'
      )
    }
    state.openCommitDiff(
      worktree.id,
      worktree.path,
      entry,
      { ...summary, subject, message },
      detectLanguage(entry.path),
      options
    )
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
