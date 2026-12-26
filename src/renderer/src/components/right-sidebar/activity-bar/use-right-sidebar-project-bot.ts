import { useMemo } from 'react'
import {
  useAppStoreFields,
  useAppStoreFieldsWhen,
  useAppStoreKey
} from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { useRepoById } from '@/store/repos/use-repository-catalog'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useBotForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import type { Bot } from '#shared/bot-types'
import {
  findProjectBotForWorktree,
  isProjectOwnedBot,
  resolveProjectBotPrimaryWorktree
} from '#shared/bots/workspaces/project-bot'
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
  'activeWorktreeId'
] as const

const WORKTREE_LOOKUP_FIELDS = ['worktreesByRepo'] as const

const selectOwnerWorktreeId = (s: Pick<AppState, (typeof OWNER_FIELDS)[number]>): string | null =>
  selectWorktreeCreationSurfaceShown(s) ? null : s.activeWorktreeId

/** Resolves the Project Bot context for either a Project Bot's home chat or a worktree of a Project that has a Project Bot. */
export function useRightSidebarProjectBotContext(
  enabled: boolean
): RightSidebarProjectBotContext | null {
  const ownerId = useAppStoreFields(OWNER_FIELDS, selectOwnerWorktreeId)
  const shownOwnerId = enabled ? ownerId : null
  const physicalOwnerId = shownOwnerId ? physicalWorkspaceOf(shownOwnerId) : null
  const isFolderWorkspace = parseWorkspaceKey(physicalOwnerId ?? '')?.type === 'folder'

  const homeBot = useBotForWorkspace(isFolderWorkspace ? physicalOwnerId : null)
  const isProjectBotHome = Boolean(homeBot && isProjectOwnedBot(homeBot))

  const activeWorktree = useWorktreeById(
    enabled && shownOwnerId && !isFolderWorkspace ? shownOwnerId : null
  )
  const activeRepo = useRepoById(activeWorktree?.repoId ?? null)

  const botsEnabled = useBotsEnabled()
  const needsWorktreeBotLookup = Boolean(
    enabled && botsEnabled && activeWorktree && !isFolderWorkspace
  )
  const allBots = useBots(needsWorktreeBotLookup, 'roster')

  const needsProjectCatalog = isProjectBotHome || needsWorktreeBotLookup
  const projects = useAppStoreKey('projects')
  const projectHostSetups = useAppStoreKey('projectHostSetups')
  const repos = useAppStoreKey('repos')

  const resolvedHomeTarget = useAppStoreFieldsWhen(
    isProjectBotHome && Boolean(homeBot),
    WORKTREE_LOOKUP_FIELDS,
    (s) =>
      homeBot
        ? resolveProjectBotPrimaryWorktree({
            bot: homeBot,
            projects,
            projectHostSetups,
            repos,
            worktreesByRepo: s.worktreesByRepo
          })
        : null,
    null
  )

  return useMemo<RightSidebarProjectBotContext | null>(() => {
    if (!enabled || !needsProjectCatalog) {
      return null
    }
    if (isProjectBotHome && homeBot) {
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
    const worktreeBot = findProjectBotForWorktree({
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
    resolvedHomeTarget,
    activeWorktree,
    needsWorktreeBotLookup,
    activeRepo,
    allBots,
    projects,
    projectHostSetups
  ])
}
