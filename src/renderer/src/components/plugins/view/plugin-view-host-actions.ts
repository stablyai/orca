import type {
  PluginViewReply,
  PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { dispatchAppCommand } from '@/lib/app-commands/app-command-dispatch'
import {
  openBotHome,
  openBotHomeTabById,
  readBots,
  readBotsEnabled,
  readHostBots,
  refreshBotHost
} from '@/lib/bot-catalog'
import { readBotHostIds, readBotHostListed, readBotHostState } from '@/lib/bot-catalog-snapshot'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import {
  activateAndRevealFolderWorkspaceWithOutcome,
  activateAndRevealWorkspaceWithOutcome
} from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  LOCAL_EXECUTION_HOST_ID,
  canonicalExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import type { AppState } from '@/store/types'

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
 *  this window's workspace id, folder path and host. With `hostId`, only that host's copy matches,
 *  so a workspace two hosts both have is never the other's. */
function resolveWorkspace(
  workspaceId: string,
  hostId?: ExecutionHostId
): { id: string; root: string; hostId: ExecutionHostId } | null {
  const state = useAppStore.getState()
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    const folder = selectFolderWorkspaces(state)?.find(
      (entry) =>
        entry.id === scope.folderWorkspaceId &&
        (hostId === undefined ||
          getFolderWorkspaceHostId(entry, state.projectGroups ?? []) === hostId)
    )
    if (!folder) {
      return null
    }
    const ownerHostId = getFolderWorkspaceHostId(folder, state.projectGroups ?? [])
    return { id: workspaceId, root: folder.folderPath, hostId: ownerHostId }
  }
  const worktrees = selectWorktreesByRepo(state)
  const all = Object.values(worktrees).flat()
  const identity = workspaceId.startsWith('identity:') ? workspaceId.slice(9) : null
  const worktree = identity
    ? all.find(
        (entry) =>
          entry.identity?.key === identity &&
          (hostId === undefined || (entry.hostId ?? LOCAL_EXECUTION_HOST_ID) === hostId)
      )
    : hostId === undefined
      ? getIndexedWorktreeMap(worktrees).get(workspaceId)
      : all.find(
          (entry) =>
            entry.id === workspaceId && (entry.hostId ?? LOCAL_EXECUTION_HOST_ID) === hostId
        )
  return worktree
    ? { id: worktree.id, root: worktree.path, hostId: worktree.hostId ?? LOCAL_EXECUTION_HOST_ID }
    : null
}

/** Whether this window knows `hostId`: this machine, a paired runtime it lists, or a host a listed
 *  workspace records. Why: tells an unknown host apart from a workspace missing on a known one. */
function isKnownWorkspaceHost(state: AppState, hostId: string): boolean {
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    return true
  }
  const parsed = parseExecutionHostId(hostId)
  if (!parsed) {
    return false
  }
  if (parsed.kind === 'runtime') {
    return (state.runtimeEnvironments ?? []).some(
      (environment) => environment.id === parsed.environmentId
    )
  }
  const hosts = new Set<string>([
    ...Object.values(selectWorktreesByRepo(state) ?? {})
      .flat()
      .map((entry) => entry.hostId ?? LOCAL_EXECUTION_HOST_ID),
    ...(selectFolderWorkspaces(state) ?? []).map((folder) =>
      getFolderWorkspaceHostId(folder, state.projectGroups ?? [])
    )
  ])
  return hosts.has(hostId)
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

/** `workspace.open` of a workspace on a connected server: Orca's window holds that host's catalog
 *  and activates it as a sidebar click does. */
export function openWorkspaceOnHost(
  request: Extract<PluginViewRequest, { kind: 'open-workspace' }>
): PluginViewReply {
  const { requestId, workspaceId } = request
  const hostId = canonicalExecutionHostId(request.hostId)
  if (!hostId) {
    return fail(requestId, 'host_not_found', `No host is named ${request.hostId}.`)
  }
  const state = useAppStore.getState()
  const workspace = resolveWorkspace(workspaceId, hostId)
  if (!workspace) {
    return isKnownWorkspaceHost(state, hostId)
      ? fail(requestId, 'workspace_not_found', `No workspace ${workspaceId} is on ${hostId}.`)
      : fail(requestId, 'host_not_found', `No connected host is named ${hostId}.`)
  }
  const scope = parseWorkspaceKey(workspace.id)
  if (scope?.type === 'folder') {
    // A bot's Home opens as the bot's page, whose Home chat is its surface, never a seeded terminal.
    const bot = readBotsEnabled()
      ? findBotByWorkspace(
          readBots(),
          folderWorkspaceKey(scope.folderWorkspaceId),
          workspace.hostId
        )
      : null
    if (bot) {
      return openBotHome(bot)
        ? { requestId, ok: true }
        : fail(requestId, 'action_failed', `Orca cannot open that agent's Home.`)
    }
  }
  const outcome = activateAndRevealWorkspaceWithOutcome(workspace.id, {
    executionHostId: workspace.hostId
  })
  if ('refused' in outcome) {
    return outcome.refused.reason === 'path-blocked'
      ? fail(requestId, 'action_failed', `Orca cannot open that workspace's path.`)
      : fail(requestId, 'workspace_not_found', `No workspace ${workspaceId} is on ${hostId}.`)
  }
  return { requestId, ok: true }
}

/** `bot.open`: a bot's Home/chat, as a sidebar click opens it. Without `hostId`, every listed bot
 *  host is searched, and two hosts with the id are refused rather than one picked. */
export async function openBotHomeFromRequest(
  request: Extract<PluginViewRequest, { kind: 'open-bot' }>
): Promise<PluginViewReply> {
  const { requestId, botId } = request
  const hostId = request.hostId === undefined ? undefined : canonicalExecutionHostId(request.hostId)
  if (hostId === null) {
    return fail(requestId, 'host_not_found', `No host is named ${request.hostId}.`)
  }
  const listedHosts = readBotHostIds()
  if (hostId !== undefined && !listedHosts.includes(hostId)) {
    return fail(requestId, 'host_not_found', `No connected host is named ${hostId}.`)
  }
  const hosts = hostId === undefined ? listedHosts : [hostId]
  if (hostId === undefined) {
    // A listed live host whose list has not landed yet can hide a second host with this id, which
    // would make a lone local match wrong: read those catalogs before deciding.
    const unread = hosts.filter(
      (host) => readBotHostState(host) === 'live' && !readBotHostListed(host)
    )
    if (unread.length > 0) {
      await Promise.all(unread.map((host) => refreshBotHost(host)))
    }
    const unreadable = hosts.filter(
      (host) => readBotHostState(host) === 'live' && !readBotHostListed(host)
    )
    if (unreadable.length > 0) {
      return fail(
        requestId,
        'action_failed',
        `Orca could not read the bot list on ${unreadable.join(', ')}; pass hostId to pick one host.`
      )
    }
  }
  const matches = hosts.filter((host) => readHostBots(host).some((bot) => bot.id === botId))
  if (matches.length > 1) {
    return fail(requestId, 'ambiguous_bot', `Two hosts have bot ${botId}; pass hostId to pick one.`)
  }
  const target = matches[0] ?? hostId
  if (!target) {
    return fail(requestId, 'bot_not_found', `No bot ${botId} is listed on a connected host.`)
  }
  // A host whose bots were not read yet is refreshed by the sidebar's own open path.
  return (await openBotHomeTabById({ hostId: target, id: botId }))
    ? { requestId, ok: true }
    : fail(requestId, 'bot_not_found', `No bot ${botId} is on ${target}.`)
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
