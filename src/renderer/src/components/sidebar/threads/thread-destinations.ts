import { useCallback, useMemo } from 'react'
import { composedCommandFilter } from '@/components/ui/command-composed-filter'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { getActivityThreadWorkspaceTitle } from '@/lib/workspace/activity/activity-thread-display'
import { resolveQualifiedWorktreeExecutionOwner } from '@/lib/workspace/ownership/qualified-worktree-execution-owner'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { findIndexedProjectGroupOwner } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { findBotByWorkspace } from '../../bots/bot-workspace'
import { selectFolderAncestorsByIdentity } from '../../bots/use-worktree-bot'
import { isBotHome } from '../../../../../shared/bots/bot-homes'
import {
  type ExecutionHostId,
  getRepoExecutionHostId,
  parseRoutableExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  getFolderWorkspaceWorktree,
  projectGroupIdFromRepoId
} from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { THREAD_HOME_GROUP_PREFIX } from '../../../../../shared/folder-workspaces/thread-home'
import { physicalWorkspaceOf } from '../../../../../shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  composeWorktreeHostIdentity,
  getWorktreeHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { ActivityThreadSnapshot } from '../../activity/threads/activity-thread-projection'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

export type ThreadDestinationStore = Pick<
  ActivityThreadSnapshot['storeData'],
  'repos' | 'projectGroups' | 'folderWorkspaces' | 'worktreesByRepo'
>

export type ThreadDestinationOption = {
  key: string
  workspace: Worktree
  hostId: ExecutionHostId
  hostName: string | null
  repo: ActivityThreadSnapshot['storeData']['repos'][number] | null
  title: string
  current: boolean
}

export type ThreadDestinationContext = {
  current: string | null
  currentHost: ExecutionHostId | null
  environments: AppState['runtimeEnvironments']
  ssh: AppState['sshTargetLabels']
}

export function collectThreadDestinationOptions(
  store: ThreadDestinationStore,
  isBot: (workspace: Worktree) => boolean,
  { current, currentHost, environments, ssh }: ThreadDestinationContext
): ThreadDestinationOption[] {
  const worktrees = selectWorktreesByRepo(store)
  const folders = selectFolderWorkspaces(store).flatMap((folder) => {
    const group = findIndexedProjectGroupOwner(
      store.projectGroups,
      folder.projectGroupId,
      folder.executionHostId || folder.connectionId ? getRepoExecutionHostId(folder) : undefined
    )
    return group
      ? [
          getFolderWorkspaceWorktree(folder, {
            hostId: getRepoExecutionHostId(group),
            connectionId: folder.connectionId ?? group.connectionId ?? null
          })
        ]
      : []
  })
  const destinations: ThreadDestinationOption[] = []
  for (const workspace of [...getIndexedAllWorktrees(worktrees), ...folders]) {
    if (
      workspace.isArchived ||
      workspace.isBare ||
      workspace.botOwner ||
      workspace.orchestrationProvenance ||
      projectGroupIdFromRepoId(workspace.repoId)?.startsWith(THREAD_HOME_GROUP_PREFIX) ||
      isBot(workspace)
    ) {
      continue
    }
    const hostId =
      workspace.hostId ??
      resolveQualifiedWorktreeExecutionOwner(worktrees, store.repos, workspace.id)?.hostId
    if (!hostId) {
      continue
    }
    const host = parseRoutableExecutionHostId(hostId)
    if (!host) {
      continue
    }
    const repo = findIndexedRepoOwnerForHost(store.repos, workspace.repoId, hostId)
    const hostName =
      host.kind === 'runtime'
        ? (environments.find((env) => env.id === host.environmentId)?.name ?? host.environmentId)
        : host.kind === 'ssh'
          ? (ssh.get(host.targetId) ?? host.targetId)
          : null
    const name = getActivityThreadWorkspaceTitle(workspace)
    const title = [repo?.displayName !== name ? repo?.displayName : null, name]
      .filter(Boolean)
      .join(' / ')
    destinations.push({
      key: composeWorktreeHostIdentity(hostId, workspace.id),
      workspace,
      hostId,
      hostName,
      repo,
      title,
      current: workspace.id === current && (!currentHost || hostId === currentHost)
    })
  }
  destinations.sort(
    (a, b) =>
      Number(b.current) - Number(a.current) ||
      b.workspace.lastActivityAt - a.workspace.lastActivityAt
  )
  return destinations
}

export function matchThreadDestination(_id: string, search: string, keywords: string[] = []) {
  const [name = '', ...context] = keywords
  const query = search.trim().normalize().toLowerCase()
  const normalized = name.normalize().toLowerCase()
  if (normalized === query) {
    return 1
  }
  if (normalized.startsWith(query)) {
    return 0.9
  }
  if (normalized.endsWith(query)) {
    return 0.85
  }
  if (normalized.includes(query)) {
    return 0.8
  }
  if (context.some((field) => field.normalize().toLowerCase().includes(query))) {
    return 0.6
  }
  return composedCommandFilter(name, query) * 0.5
}

export function useThreadDestinationIsBot(): (workspace: Worktree) => boolean {
  const bots = useBots()
  const groups = useBotGroups()
  const statuses = useRuntimeStatusByEnvironmentId()
  const ancestors = useAppStoreFields(
    [
      'worktreesByRepo',
      'worktreeLineageById',
      'crossStoreLineageByStoreKey',
      'ownLineageInstallationId',
      'removedRuntimeEnvironmentIds',
      'pendingSidebarParents',
      'workspaceLineageByChildKey',
      'folderWorkspaces'
    ],
    (state) => selectFolderAncestorsByIdentity(state, statuses)
  )
  const botsByHomeFolder = useMemo(() => Map.groupBy(bots, (bot) => bot.folderWorkspaceId), [bots])
  const groupHomes = useMemo(
    () => new Set<string>(groups.map((group) => folderWorkspaceKey(group.folderWorkspaceId))),
    [groups]
  )
  return useCallback(
    (workspace: Worktree) =>
      Boolean(
        findBotByWorkspace(bots, workspace.id, workspace.hostId) ||
        groupHomes.has(physicalWorkspaceOf(workspace.id)) ||
        (bots.length > 0 &&
          ancestors
            .get(getWorktreeHostIdentity(workspace))
            ?.some((folder) =>
              botsByHomeFolder.get(folder.id)?.some((bot) => isBotHome(folder, bot))
            ))
      ),
    [bots, botsByHomeFolder, groupHomes, ancestors]
  )
}
