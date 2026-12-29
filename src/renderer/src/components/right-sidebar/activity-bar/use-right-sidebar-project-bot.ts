import { useMemo } from 'react'
import {
  useAppStoreFields,
  useAppStoreFieldsWhen,
  useAppStoreKey
} from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { useRepoById } from '@/store/repos/use-repository-catalog'
import {
  findFolderWorkspaceRecord,
  selectFolderWorkspaceOnHost
} from '@/store/workspaces/catalog/folder-workspace-record-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useBotForWorkspace, useBotGroupForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { selectPendingCreationShown } from '@/lib/workspace/creation/worktree-creation-surface'
import type { Bot } from '#shared/bot-types'
import {
  findProjectBotForFolderWorkspace,
  findProjectBotForWorktree,
  isProjectOwnedBot,
  resolveProjectBotPrimaryWorktree
} from '#shared/bots/workspaces/project-bot'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'

export type RightSidebarProjectBotContext =
  | {
      mode: 'bot-home'
      bot: Bot
      targetWorktree: Worktree | null
      targetRepo: Repo | null
    }
  | {
      mode: 'project-worktree'
      bot: Bot
      targetWorktree: Worktree
      targetRepo: Repo | null
    }

const OWNER_FIELDS = [
  'activeView',
  'activePendingCreationId',
  'pendingWorktreeCreations',
  'startPages',
  'activeWorktreeId'
] as const

const WORKTREE_LOOKUP_FIELDS = ['worktreesByRepo'] as const
const FOLDER_LOOKUP_FIELDS = ['folderWorkspaces'] as const

const EMPTY_WORKTREES_BY_REPO: Readonly<Record<string, readonly Worktree[]>> = {}
const EMPTY_FOLDER_WORKSPACES: readonly FolderWorkspace[] = []

const selectOwnerWorktreeId = (s: Pick<AppState, (typeof OWNER_FIELDS)[number]>): string | null =>
  selectPendingCreationShown(s) ? null : s.activeWorktreeId

/** Resolves the Project Bot context for either a Project Bot's home chat or a worktree/TaskFolder of a Project that has a Project Bot. */
export function useRightSidebarProjectBotContext(
  enabled: boolean
): RightSidebarProjectBotContext | null {
  const ownerId = useAppStoreFields(OWNER_FIELDS, selectOwnerWorktreeId)
  const activeHostId = useAppStoreKey('activeWorkspaceExecutionHostId') ?? undefined
  const shownOwnerId = enabled ? ownerId : null
  const physicalOwnerId = shownOwnerId ? physicalWorkspaceOf(shownOwnerId) : null
  const parsedWorkspaceScope = parseWorkspaceKey(physicalOwnerId ?? '')
  const isFolderWorkspace = parsedWorkspaceScope?.type === 'folder'

  const homeBot = useBotForWorkspace(isFolderWorkspace ? physicalOwnerId : null, activeHostId)
  const homeGroup = useBotGroupForWorkspace(isFolderWorkspace && !homeBot ? physicalOwnerId : null)
  const isProjectBotHome = Boolean(homeBot && isProjectOwnedBot(homeBot))
  const isNonBotFolderWorkspace = Boolean(isFolderWorkspace && !homeBot && !homeGroup)

  const activeWorktree = useWorktreeById(
    enabled && shownOwnerId && (!isFolderWorkspace || isNonBotFolderWorkspace) ? shownOwnerId : null
  )
  const activeRepo = useRepoById(!isFolderWorkspace ? (activeWorktree?.repoId ?? null) : null)

  const botsEnabled = useBotsEnabled()
  const needsWorktreeBotLookup = Boolean(
    enabled && botsEnabled && activeWorktree && (!isFolderWorkspace || isNonBotFolderWorkspace)
  )
  const allBots = useBots(needsWorktreeBotLookup, 'roster')

  const needsProjectCatalog = isProjectBotHome || needsWorktreeBotLookup
  const projects = useAppStoreKey('projects')
  const projectHostSetups = useAppStoreKey('projectHostSetups')
  const repos = useAppStoreKey('repos')
  const projectGroups = useAppStoreKey('projectGroups')

  // Select the stable map reference here and derive the target inside useMemo so useSyncExternalStore never loops.
  const worktreesByRepo = useAppStoreFieldsWhen(
    isProjectBotHome && Boolean(homeBot),
    WORKTREE_LOOKUP_FIELDS,
    selectWorktreesByRepo,
    EMPTY_WORKTREES_BY_REPO
  )
  const folderWorkspaces = useAppStoreFieldsWhen(
    Boolean(needsWorktreeBotLookup && isNonBotFolderWorkspace),
    FOLDER_LOOKUP_FIELDS,
    selectFolderWorkspaces,
    EMPTY_FOLDER_WORKSPACES
  )

  return useMemo<RightSidebarProjectBotContext | null>(() => {
    if (!enabled || !needsProjectCatalog) {
      return null
    }
    if (isProjectBotHome && homeBot) {
      const resolvedHomeTarget = resolveProjectBotPrimaryWorktree({
        bot: homeBot,
        projects,
        projectHostSetups,
        repos,
        worktreesByRepo
      })
      return {
        mode: 'bot-home',
        bot: homeBot,
        targetWorktree: resolvedHomeTarget?.worktree ?? null,
        targetRepo: resolvedHomeTarget?.repo ?? null
      }
    }
    if (!activeWorktree || !needsWorktreeBotLookup) {
      return null
    }
    const worktreeBot = isNonBotFolderWorkspace
      ? findProjectBotForFolderWorkspace({
          folderWorkspace:
            parsedWorkspaceScope?.type === 'folder'
              ? ((activeHostId
                  ? selectFolderWorkspaceOnHost(
                      { folderWorkspaces, repos, projectGroups },
                      parsedWorkspaceScope.folderWorkspaceId,
                      activeHostId
                    )
                  : undefined) ??
                findFolderWorkspaceRecord(
                  folderWorkspaces,
                  parsedWorkspaceScope.folderWorkspaceId,
                  activeHostId
                ) ??
                null)
              : null,
          bots: allBots
        })
      : findProjectBotForWorktree({
          worktree: activeWorktree,
          repo: activeRepo,
          bots: allBots,
          projects,
          projectHostSetups
        })
    if (!worktreeBot) {
      return null
    }
    return {
      mode: 'project-worktree',
      bot: worktreeBot,
      targetWorktree: activeWorktree,
      targetRepo: activeRepo
    }
  }, [
    enabled,
    needsProjectCatalog,
    isProjectBotHome,
    homeBot,
    worktreesByRepo,
    activeWorktree,
    needsWorktreeBotLookup,
    isNonBotFolderWorkspace,
    parsedWorkspaceScope,
    activeHostId,
    folderWorkspaces,
    projectGroups,
    activeRepo,
    allBots,
    projects,
    projectHostSetups,
    repos
  ])
}
