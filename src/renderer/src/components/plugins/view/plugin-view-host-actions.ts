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
import {
  getPreferredSite,
  resolveJiraIssueUrl
} from '@/components/new-workspace/source-search/jira-issue-url-resolution'
import { parseJiraIssueUrl } from '../../../../../shared/jira/jira-issue-url'
import { resolveJiraSourceHostId } from '../../../../../shared/jira/jira-source-host'
import { normalizeTaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import {
  normalizeVisibleTaskProviders,
  restoreAvailableDefaultTaskProvider
} from '../../../../../shared/work-items/task-providers'

/** A plugin worker's `editor.open` and `commands.run`, and a plugin's `tasks.openJiraIssue`, run in
 *  this window. */

// Same project id Cmd-J gives an account-backed Jira source that has no repository.
const ACCOUNT_BACKED_PROJECT_ID = 'account-backed-task-source'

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

/** `tasks.openJiraIssue`: reads the issue through the Jira connection of the focused workspace's host
 *  (this desktop's for an SSH one) and opens it in Tasks only when the read succeeds and Tasks' own
 *  host is connected to Jira. Why the reason stays in the console: the plugin would otherwise learn
 *  which Jira sites the person connected. */
export async function openJiraIssueInTasks(
  request: Extract<PluginViewRequest, { kind: 'open-jira-issue' }>
): Promise<PluginViewReply> {
  const { requestId } = request
  const notOpened = (reason: string, cause?: unknown): PluginViewReply => {
    console.warn(
      '[plugins] tasks.openJiraIssue left Tasks as it was:',
      reason,
      ...(cause === undefined ? [] : [cause])
    )
    return { requestId, ok: true, opened: false }
  }
  const parsed = parseJiraIssueUrl(request.url)
  const state = useAppStore.getState()
  const sourceContext = normalizeTaskSourceContext({
    provider: 'jira',
    projectId: ACCOUNT_BACKED_PROJECT_ID,
    hostId: resolveJiraSourceHostId({ workspaceHostId: state.activeWorkspaceExecutionHostId })
  })
  if (!parsed || !sourceContext) {
    return notOpened(parsed ? 'no-source-context' : 'not-a-jira-issue-url')
  }
  const resolution = await resolveJiraIssueUrl({
    parsed,
    sourceContext,
    force: false,
    store: state,
    pickSite: (matches, status) =>
      getPreferredSite(matches, null, status.selectedSiteId, status.activeSiteId)
  })
  if (resolution.kind === 'failed') {
    return notOpened(resolution.errorKind, resolution.cause)
  }
  if (resolution.kind !== 'resolved' || !resolution.boundSourceContext) {
    return notOpened(resolution.kind === 'choose-account' ? 'several-accounts' : 'read-failed')
  }
  // After the read, which takes a while: with Jira hidden, Tasks would show another provider's tab.
  if (!tasksShowJira()) {
    return notOpened('jira-hidden-in-tasks')
  }
  // Tasks shows the issue only while its own host's Jira is connected, and that host can differ
  // from the focused workspace's; without it Tasks would show its Connect Jira screen.
  if (!(await useAppStore.getState().confirmJiraConnection())) {
    return notOpened('tasks-host-not-connected')
  }
  useAppStore.getState().openTaskPage(
    {
      taskSource: 'jira',
      openJiraIssue: resolution.issue,
      openJiraSourceContext: resolution.boundSourceContext
    },
    { recordTasksInteraction: false }
  )
  return { requestId, ok: true, opened: true }
}

/** Whether Tasks has a Jira tab, by the rule its provider tabs use. Jira's tab never depends on
 *  GitLab or Linear, so their availability is not needed here. */
function tasksShowJira(): boolean {
  const { settings } = useAppStore.getState()
  return restoreAvailableDefaultTaskProvider(
    normalizeVisibleTaskProviders(settings?.visibleTaskProviders),
    { gitlabInstalled: false, linearConnected: false },
    settings?.defaultTaskSource ?? 'github'
  ).includes('jira')
}
