import type { AppState } from '@/store/types'
import type { BotRef } from '@/lib/bot-hosts'
import {
  findIndexedRepoOwnerForHost,
  resolveIndexedRepoOwner
} from '@/lib/workspace/ownership/repo-owner-index'
import { selectFolderWorkspaceCopies } from '@/store/workspaces/catalog/folder-workspace-record-index'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  formatActivitySourceKey,
  parseActivitySourceKey
} from '#shared/agent-status/presentation/activity-hidden-sources'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '#shared/agent-session/identity/orca-session-address'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { Bot } from '#shared/bot-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '#shared/folder-workspaces/folder-workspace-host-id'
import type { Worktree } from '#shared/worktree/types'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { paneIdentityKey } from '#shared/workspace-layout/stable-pane-id'
import { botOfWorkspace } from './activity-inbox-bot-workspace'

export type ActivitySourceOrigin = {
  worktreeId: string
  hostId?: ExecutionHostId
  runtimeOwnerEnvironmentId?: string | null
  bot?: Bot | null
  session?: string | null
}

export type ActivitySourceKeys = { path: string[]; bot: Bot | null }

export const ACTIVITY_SOURCE_KEY_FIELDS = [
  'repos',
  'projectGroups',
  'folderWorkspaces'
] as const satisfies readonly (keyof AppState)[]

export const pickFields = <T>(fields: T): T => fields

export type ActivitySourceCatalog = Pick<AppState, (typeof ACTIVITY_SOURCE_KEY_FIELDS)[number]>

const CHAT_SESSION_PREFIX = 'chat:'

export const activityBotSourceKey = (bot: BotRef): string =>
  formatActivitySourceKey('bot', bot.id, bot.hostId)

export function activityChatSessionId(chatId: string): string {
  return isOrcaSessionId(chatId)
    ? formatOrcaSessionAddress(chatId)
    : `${CHAT_SESSION_PREFIX}${chatId}`
}

export function activitySessionId(paneKey: string): string {
  const chat = chatPaneKeySessionId(paneKey)
  return chat ? activityChatSessionId(chat) : paneIdentityKey(paneKey)
}

export function activityBotChatSessionKey(bot: BotRef, chatId: string): string {
  return formatActivitySourceKey('session', activityChatSessionId(chatId), bot.hostId)
}

export function activityChatSessionHost(key: string): ExecutionHostId | null {
  const source = parseActivitySourceKey(key)
  return source?.kind === 'session' &&
    (parseOrcaSessionAddress(source.id) !== null || source.id.startsWith(CHAT_SESSION_PREFIX))
    ? source.hostId
    : null
}

export const worktreeSourceOrigin = (
  worktree: Pick<Worktree, 'id' | 'hostId' | 'runtimeOwnerEnvironmentId'>
): ActivitySourceOrigin => ({
  worktreeId: worktree.id,
  hostId: worktree.hostId,
  runtimeOwnerEnvironmentId: worktree.runtimeOwnerEnvironmentId
})

export const botSourceOrigin = (bot: Bot): KnownBotSourceOrigin => ({
  worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
  hostId: bot.hostId,
  bot
})

type ProjectGroup = AppState['projectGroups'][number]
const groupsById = new WeakMap<readonly ProjectGroup[], ReadonlyMap<string, ProjectGroup[]>>()

function groupCopies(groups: readonly ProjectGroup[], groupId: string): readonly ProjectGroup[] {
  let index = groupsById.get(groups)
  if (!index) {
    const built = new Map<string, ProjectGroup[]>()
    for (const group of groups) {
      built.set(group.id, [...(built.get(group.id) ?? []), group])
    }
    index = built
    groupsById.set(groups, index)
  }
  return index.get(groupId) ?? []
}

/** The group on the member's host, else this computer's, which also holds SSH projects. */
export function sourceGroup(
  catalog: Pick<AppState, 'projectGroups'>,
  groupId: string | null | undefined,
  hostId: ExecutionHostId
): ProjectGroup | undefined {
  const copies = groupId ? groupCopies(catalog.projectGroups, groupId) : []
  return (
    copies.find((group) => getRepoExecutionHostId(group) === hostId) ??
    copies.find((group) => getRepoExecutionHostId(group) === LOCAL_EXECUTION_HOST_ID)
  )
}

function groupKeys(
  catalog: ActivitySourceCatalog,
  groupId: string | null | undefined,
  hostId: ExecutionHostId
): string[] {
  const group = sourceGroup(catalog, groupId, hostId)
  return group ? [formatActivitySourceKey('group', group.id, getRepoExecutionHostId(group))] : []
}

type WorkspaceSource = { path: string[]; hostId: ExecutionHostId }

/** A row that names no host is this machine's, as the workspace owner code reads it. */
function workspaceSource(
  catalog: ActivitySourceCatalog,
  worktreeId: string,
  rowHostId: ExecutionHostId | undefined,
  ownerEnvironmentId: string | null | undefined
): WorkspaceSource {
  const host = rowHostId ?? LOCAL_EXECUTION_HOST_ID
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    const id = scope.folderWorkspaceId
    const folder = selectFolderWorkspaceCopies(catalog, id).find(
      (entry) => getFolderWorkspaceHostId(entry, catalog.projectGroups) === host
    )
    return {
      path: [
        ...groupKeys(catalog, folder?.projectGroupId, host),
        formatActivitySourceKey('folder', id, host)
      ],
      hostId: host
    }
  }
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const ownerHostId = ownerEnvironmentId ? toRuntimeExecutionHostId(ownerEnvironmentId) : null
  const repo =
    (ownerHostId && findIndexedRepoOwnerForHost(catalog.repos, repoId, ownerHostId)) ??
    findIndexedRepoOwnerForHost(catalog.repos, repoId, host)
  const hostId = repo ? getRepoExecutionHostId(repo) : (ownerHostId ?? host)
  const workspace = formatActivitySourceKey('workspace', worktreeId, hostId)
  // Another host's copy still says this is a project's, while this host's project list loads.
  return repo || resolveIndexedRepoOwner(catalog.repos, repoId).kind !== 'missing'
    ? {
        path: [
          ...groupKeys(catalog, repo?.projectGroupId, hostId),
          formatActivitySourceKey('repo', repoId, hostId),
          workspace
        ],
        hostId
      }
    : { path: [workspace], hostId }
}

function originSource(
  catalog: ActivitySourceCatalog,
  bot: Bot | null,
  origin: ActivitySourceOrigin
): WorkspaceSource {
  return bot
    ? { path: [activityBotSourceKey(bot)], hostId: bot.hostId }
    : workspaceSource(catalog, origin.worktreeId, origin.hostId, origin.runtimeOwnerEnvironmentId)
}

export type KnownBotSourceOrigin = ActivitySourceOrigin & { bot: Bot | null }

export type ActivitySourceKeyReader = (origin: KnownBotSourceOrigin) => ActivitySourceKeys

let lastReader: { catalog: ActivitySourceCatalog; read: ActivitySourceKeyReader } | null = null

export function activitySourceKeyReader(catalog: ActivitySourceCatalog): ActivitySourceKeyReader {
  if (
    lastReader &&
    ACTIVITY_SOURCE_KEY_FIELDS.every((field) => lastReader?.catalog[field] === catalog[field])
  ) {
    return lastReader.read
  }
  const own: ActivitySourceCatalog = {
    repos: catalog.repos,
    projectGroups: catalog.projectGroups,
    folderWorkspaces: selectFolderWorkspaces(catalog)
  }
  const read = createActivitySourceKeyReader(own)
  lastReader = { catalog: own, read }
  return read
}

function createActivitySourceKeyReader(catalog: ActivitySourceCatalog): ActivitySourceKeyReader {
  const byWorkspace = new Map<string, WorkspaceSource>()
  return (origin) => {
    const bot = origin.bot
    const id = `${origin.hostId ?? ''}\0${origin.runtimeOwnerEnvironmentId ?? ''}\0${origin.worktreeId}\0${bot ? activityBotSourceKey(bot) : ''}`
    let source = byWorkspace.get(id)
    if (!source) {
      source = originSource(catalog, bot, origin)
      byWorkspace.set(id, source)
    }
    const { path, hostId } = source
    return {
      path: origin.session
        ? [...path, formatActivitySourceKey('session', origin.session, hostId)]
        : path,
      bot
    }
  }
}

export function activitySourceKeys(
  state: AppState,
  bots: readonly Bot[],
  read: ActivitySourceKeyReader,
  origin: ActivitySourceOrigin
): ActivitySourceKeys {
  const bot =
    origin.bot === undefined
      ? botOfWorkspace(state, bots, { id: origin.worktreeId, hostId: origin.hostId })
      : origin.bot
  return read({ ...origin, bot })
}
