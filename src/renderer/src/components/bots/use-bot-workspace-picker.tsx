import { useCallback, useMemo, type ComponentPropsWithRef, type ReactNode } from 'react'
import { useAppStore } from '@/store'
import { useBots } from '@/lib/bot-catalog'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type {
  WorkspacePickerRepoItem,
  WorkspacePickerWorktreeItem
} from '../../../../shared/bots/bot-workspace-picker-search'
import type { WorkspaceMention } from '../../../../shared/bots/bot-workspace-mention-context'
import {
  NativeChatWorkspaceMentionTargetContext,
  NativeChatWorkspacePickerContext,
  type NativeChatWorkspaceMentionTarget,
  type NativeChatWorkspacePickerConfig
} from '../native-chat/native-chat-room-context'
import { useRecentWorkspaceMentions } from '../native-chat/native-chat-recent-workspace-mentions'
import { botMentionServer } from './bot-mention-server'
import { NativeChatComposer } from '../native-chat/composer/NativeChatComposer'
import { useBotHostLabels } from './use-bot-host-label'

export function BotGroupWorkspaceProvider({
  group,
  bots,
  children
}: {
  group: BotGroup | undefined
  bots?: readonly Bot[]
  children: ReactNode
}): React.JSX.Element {
  const catalogBots = useBots(Boolean(group) && !bots)
  const resolvedBots = bots ?? catalogBots
  const boundProjectIds = useMemo(() => {
    if (!group) {
      return []
    }
    const ids = new Set<string>()
    for (const member of group.members) {
      const bot = resolvedBots.find(
        (entry) => entry.id === member.botId && entry.hostId === group.hostId
      )
      if (bot?.projectId) {
        ids.add(bot.projectId)
      }
    }
    return [...ids]
  }, [group, resolvedBots])

  return (
    <BotWorkspacePickerProvider
      enabled={Boolean(group)}
      hostId={group?.hostId ?? null}
      boundProjectIds={boundProjectIds}
    >
      {children}
    </BotWorkspacePickerProvider>
  )
}

export function BotGroupWorkspaceComposer({
  group,
  targetPtyId = null,
  ...props
}: {
  group: BotGroup | undefined
  targetPtyId?: string | null
} & Omit<ComponentPropsWithRef<typeof NativeChatComposer>, 'targetPtyId'>): React.JSX.Element {
  return (
    <BotGroupWorkspaceProvider group={group}>
      <NativeChatComposer targetPtyId={targetPtyId} {...props} />
    </BotGroupWorkspaceProvider>
  )
}

export function BotWorkspacePickerProvider({
  enabled,
  hostId,
  boundProjectIds,
  children
}: {
  enabled: boolean
  hostId: ExecutionHostId | null
  boundProjectIds: readonly string[]
  children: ReactNode
}): React.JSX.Element {
  const repos = useAppStore((state) => state.repos)
  const projects = useAppStore((state) => state.projects)
  const projectHostSetups = useAppStore((state) => state.projectHostSetups)
  const worktreesByRepo = useAppStore(selectWorktreesByRepo)
  const folderWorkspaces = useAppStore(selectFolderWorkspaces)
  const bots = useBots(enabled)
  const recent = useRecentWorkspaceMentions()

  const botHomeIds = useMemo(() => new Set(bots.map((bot) => bot.folderWorkspaceId)), [bots])

  const boundRepoIds = useMemo(() => {
    const ids = new Set<string>()
    if (!enabled || boundProjectIds.length === 0) {
      return ids
    }
    const projectSet = new Set(boundProjectIds)
    for (const project of projects) {
      if (!projectSet.has(project.id)) {
        continue
      }
      for (const repoId of project.sourceRepoIds) {
        ids.add(repoId)
      }
      for (const member of project.members ?? []) {
        if (member.repoId) {
          ids.add(member.repoId)
        }
      }
    }
    for (const setup of projectHostSetups) {
      if (projectSet.has(setup.projectId)) {
        ids.add(setup.repoId)
      }
    }
    return ids
  }, [boundProjectIds, enabled, projectHostSetups, projects])

  const allHostIds = useMemo(() => {
    const ids = new Set<ExecutionHostId>()
    if (!enabled) {
      return []
    }
    for (const repo of repos) {
      const repoHost = getRepoExecutionHostId(repo)
      if (hostId && repoHost !== hostId) {
        ids.add(repoHost)
      }
    }
    return [...ids]
  }, [enabled, hostId, repos])

  const hostLabels = useBotHostLabels(allHostIds)

  const recentRepoOrder = useMemo(
    () => new Map(recent.repos.map((id, index) => [id, index])),
    [recent.repos]
  )
  const recentWorktreeOrder = useMemo(
    () => new Map(recent.worktrees.map((id, index) => [id, index])),
    [recent.worktrees]
  )

  const visibleRepos = useMemo<WorkspacePickerRepoItem[]>(() => {
    if (!enabled) {
      return []
    }
    return repos
      .filter((repo) => !repo.hiddenAt)
      .flatMap((repo): WorkspacePickerRepoItem[] => {
        const repoHost = getRepoExecutionHostId(repo)
        const sameHost = hostId === null || repoHost === hostId
        const server = sameHost ? undefined : (botMentionServer(repoHost) ?? undefined)
        // Only local chats can address paired runtime servers via `--on <server>`.
        if (!sameHost && (hostId !== LOCAL_EXECUTION_HOST_ID || !server)) {
          return []
        }
        const recentOrder =
          recentRepoOrder.get(`${repoHost}:${repo.id}`) ?? recentRepoOrder.get(repo.id)
        return [
          {
            id: repo.id,
            displayName: repo.displayName,
            path: repo.path,
            kind: isFolderRepo(repo) ? 'folder' : 'git',
            hostId: repoHost,
            ...(server ? { server, hostLabel: hostLabels.get(repoHost) } : {}),
            ...(boundRepoIds.has(repo.id) ? { isBoundProject: true } : {}),
            ...(recentOrder !== undefined ? { recentOrder } : {})
          }
        ]
      })
  }, [boundRepoIds, enabled, hostId, hostLabels, recentRepoOrder, repos])

  const repoByKey = useMemo(() => {
    const map = new Map<string, WorkspacePickerRepoItem>()
    for (const repo of visibleRepos) {
      map.set(`${repo.hostId}:${repo.id}`, repo)
      if (!repo.server && !map.has(repo.id)) {
        map.set(repo.id, repo)
      }
    }
    return map
  }, [visibleRepos])

  const visibleWorktrees = useMemo<WorkspacePickerWorktreeItem[]>(() => {
    if (!enabled) {
      return []
    }
    const items: WorkspacePickerWorktreeItem[] = []
    for (const worktree of getIndexedAllWorktrees(worktreesByRepo)) {
      if (worktree.isArchived) {
        continue
      }
      const wtHost = worktree.hostId ?? LOCAL_EXECUTION_HOST_ID
      const sameHost = hostId === null || wtHost === hostId
      const server = sameHost ? undefined : (botMentionServer(wtHost) ?? undefined)
      if (!sameHost && (hostId !== LOCAL_EXECUTION_HOST_ID || !server)) {
        continue
      }
      const parentRepo =
        repoByKey.get(`${wtHost}:${worktree.repoId}`) ?? repoByKey.get(worktree.repoId)
      if (!parentRepo || parentRepo.kind === 'folder') {
        continue
      }
      const recentOrder =
        recentWorktreeOrder.get(`${wtHost}:${worktree.id}`) ?? recentWorktreeOrder.get(worktree.id)
      items.push({
        id: worktree.id,
        repoId: worktree.repoId,
        repoName: parentRepo.displayName,
        displayName: worktree.displayName,
        branch: worktree.branch || worktree.displayName,
        path: worktree.path,
        isMainWorktree: worktree.isMainWorktree,
        hostId: wtHost,
        ...(server ? { server, hostLabel: hostLabels.get(wtHost) } : {}),
        ...(boundRepoIds.has(worktree.repoId) ? { isBoundProject: true } : {}),
        ...(recentOrder !== undefined ? { recentOrder } : {})
      })
    }
    for (const folder of folderWorkspaces) {
      if (folder.isArchived || botHomeIds.has(folder.id)) {
        continue
      }
      const fHost = folder.executionHostId ?? LOCAL_EXECUTION_HOST_ID
      const sameHost = hostId === null || fHost === hostId
      const server = sameHost ? undefined : (botMentionServer(fHost) ?? undefined)
      if (!sameHost && (hostId !== LOCAL_EXECUTION_HOST_ID || !server)) {
        continue
      }
      const recentOrder =
        recentWorktreeOrder.get(`${fHost}:${folder.id}`) ?? recentWorktreeOrder.get(folder.id)
      items.push({
        id: folder.id,
        repoId: folder.projectId ?? '',
        repoName: '',
        displayName: folder.name,
        branch: folder.name,
        path: folder.folderPath,
        hostId: fHost,
        isFolderWorkspace: true,
        ...(server ? { server, hostLabel: hostLabels.get(fHost) } : {}),
        ...(recentOrder !== undefined ? { recentOrder } : {})
      })
    }
    return items
  }, [
    botHomeIds,
    boundRepoIds,
    enabled,
    folderWorkspaces,
    hostId,
    hostLabels,
    recentWorktreeOrder,
    repoByKey,
    worktreesByRepo
  ])

  const pickerConfig = useMemo<NativeChatWorkspacePickerConfig>(
    () => ({
      enabled,
      hostId,
      boundRepoIds,
      repos: visibleRepos,
      worktrees: visibleWorktrees
    }),
    [boundRepoIds, enabled, hostId, visibleRepos, visibleWorktrees]
  )

  const targetLookup = useCallback(
    (
      kind: WorkspaceMention['kind'],
      id: string,
      server?: string
    ): NativeChatWorkspaceMentionTarget | undefined => {
      if (!enabled || (visibleRepos.length === 0 && visibleWorktrees.length === 0)) {
        return undefined
      }
      if (kind === 'repo') {
        const repo = visibleRepos.find((entry) => entry.id === id && entry.server === server)
        if (!repo) {
          return { missing: true }
        }
        return {
          label: repo.displayName,
          path: repo.path,
          isFolder: repo.kind === 'folder',
          ...(repo.hostLabel ? { detail: repo.hostLabel } : {})
        }
      }
      if (kind === 'new-worktree') {
        if (!id) {
          return {}
        }
        const repo = visibleRepos.find((entry) => entry.id === id && entry.server === server)
        return repo ? { label: repo.displayName, path: repo.path } : { missing: true }
      }
      if (kind === 'folder') {
        const wt = visibleWorktrees.find(
          (entry) => entry.isFolderWorkspace && entry.id === id && entry.server === server
        )
        return wt ? { label: wt.displayName, path: wt.path, isFolder: true } : { missing: true }
      }
      const wt = visibleWorktrees.find(
        (entry) => !entry.isFolderWorkspace && entry.id === id && entry.server === server
      )
      if (!wt) {
        return { missing: true }
      }
      return {
        label: wt.repoName,
        detail: wt.branch || wt.displayName,
        path: wt.path
      }
    },
    [enabled, visibleRepos, visibleWorktrees]
  )

  return (
    <NativeChatWorkspacePickerContext.Provider value={pickerConfig}>
      <NativeChatWorkspaceMentionTargetContext.Provider value={targetLookup}>
        {children}
      </NativeChatWorkspaceMentionTargetContext.Provider>
    </NativeChatWorkspacePickerContext.Provider>
  )
}
