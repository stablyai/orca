import { useMemo } from 'react'
import { readBots, useBots } from '@/lib/bot-catalog'
import { selectBotsListed } from '@/components/sidebar/sidebar-section-visibility'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreFields, useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import {
  getBotHiddenWorktreeIdentities,
  getBotHomes
} from '../../../../../shared/bots/workspaces/bot-homes'
import {
  computeRepresentedProjectBotKeys,
  filterSidebarHiddenWorktreeBots
} from '../../../../../shared/bots/workspaces/project-bot'
import {
  readRepresentedProjectBotKeys,
  useRepresentedProjectBotKeys
} from '@/components/sidebar/worktree-list/listing/project-bot-representation'
import type { Bot } from '../../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { Project, ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  type BotStoreInstallations,
  selectBotStoreInstallations,
  selectStampedBotWorktrees,
  useBotLineageChildren,
  useBotStoreInstallations,
  useStampedBotWorktrees
} from '../work/use-bot-worker-statuses'

const NO_FOLDERS: readonly FolderWorkspace[] = []
const NO_PROJECTS: readonly Project[] = []
const NO_SETUPS: readonly ProjectHostSetup[] = []
const NO_REPOS: readonly Repo[] = []
const NONE: ReadonlySet<string> = new Set()

function hiddenIdentities(
  botHomes: ReturnType<typeof getBotHomes<Bot, FolderWorkspace>>,
  childrenByParent: ReadonlyMap<string, readonly Worktree[]>,
  rows: readonly Worktree[],
  installations: BotStoreInstallations
): ReadonlySet<string> {
  if (botHomes.length === 0) {
    return NONE
  }
  return getBotHiddenWorktreeIdentities(
    botHomes.map(({ home }) => home),
    childrenByParent,
    {
      rows,
      owners: botHomes.map(({ bot }) => ({
        botId: bot.id,
        hostId: bot.hostId,
        installationId: installations.get(bot.hostId)
      }))
    }
  )
}

/** Host identities hidden from Projects while Hide bot workspaces is on (bot-listed and top-level creates). */
export function readBotHiddenWorktreeIdentities(
  state: AppState,
  statuses: RuntimeStatuses
): ReadonlySet<string> {
  const allBots = state.hideBotCreatedWorkspaces && selectBotsListed(state) ? readBots() : []
  if (!allBots.length) {
    return NONE
  }
  const representedProjectBotKeys =
    readRepresentedProjectBotKeys() ??
    computeRepresentedProjectBotKeys({
      bots: allBots,
      projects: state.projects,
      projectHostSetups: state.projectHostSetups,
      repos: state.repos,
      projectsGroupedByRepo: state.groupBy === 'repo'
    })
  const bots = filterSidebarHiddenWorktreeBots(allBots, representedProjectBotKeys)
  if (!bots.length) {
    return NONE
  }
  const homes = getBotHomes(bots, selectFolderWorkspaces(state))
  return hiddenIdentities(
    homes,
    selectSidebarChildrenByParentIdentity(state, statuses),
    selectStampedBotWorktrees(state),
    selectBotStoreInstallations(state, statuses, new Set(homes.map(({ bot }) => bot.hostId)))
  )
}

/** Host identities hidden from Projects while Hide bot workspaces is on (bot-listed and top-level creates). */
export function useBotHiddenWorktreeIdentities(): ReadonlySet<string> {
  const hideBotCreated = useAppStoreKey('hideBotCreatedWorkspaces')
  const botsEnabled = useAppStoreFields(['settings', 'orcaProfileAuthStatus'], selectBotsListed)
  const allBots = useBots(hideBotCreated && botsEnabled)
  const publishedRepresentedProjectBotKeys = useRepresentedProjectBotKeys()
  const needsFallbackRepresentation =
    allBots.length > 0 && publishedRepresentedProjectBotKeys === null
  const projects = useAppStoreKeyWhen(
    needsFallbackRepresentation,
    'projects',
    (value) => value,
    NO_PROJECTS
  )
  const projectHostSetups = useAppStoreKeyWhen(
    needsFallbackRepresentation,
    'projectHostSetups',
    (value) => value,
    NO_SETUPS
  )
  const repos = useAppStoreKeyWhen(needsFallbackRepresentation, 'repos', (value) => value, NO_REPOS)
  const groupBy = useAppStoreKeyWhen(
    needsFallbackRepresentation,
    'groupBy',
    (value) => value,
    'repo'
  )
  const representedProjectBotKeys = useMemo(
    () =>
      publishedRepresentedProjectBotKeys ??
      (allBots.length === 0
        ? NONE
        : computeRepresentedProjectBotKeys({
            bots: allBots,
            projects,
            projectHostSetups,
            repos,
            projectsGroupedByRepo: groupBy === 'repo'
          })),
    [publishedRepresentedProjectBotKeys, allBots, projects, projectHostSetups, repos, groupBy]
  )
  const bots = useMemo(
    () => filterSidebarHiddenWorktreeBots(allBots, representedProjectBotKeys),
    [allBots, representedProjectBotKeys]
  )
  const folderWorkspaces = useAppStoreKeyWhen(
    bots.length > 0,
    'folderWorkspaces',
    (folders) => folders,
    NO_FOLDERS
  )
  const stampedRows = useStampedBotWorktrees(bots.length > 0)
  // With no bot to list, Projects skip the sidebar-wide children projection.
  const childrenByParent = useBotLineageChildren(bots.length > 0)
  const botHomes = useMemo(() => getBotHomes(bots, folderWorkspaces), [bots, folderWorkspaces])
  const installations = useBotStoreInstallations(botHomes, ({ bot }) => bot.hostId)
  return useMemo(
    () => hiddenIdentities(botHomes, childrenByParent, stampedRows, installations),
    [botHomes, stampedRows, childrenByParent, installations]
  )
}
