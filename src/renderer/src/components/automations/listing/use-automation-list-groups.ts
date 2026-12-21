import { useMemo } from 'react'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  getAutomationRunProjectId,
  getAutomationRunRepoId
} from '../../../../../shared/automations/history/automation-run-identity'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { automationListBotHost, rowOnBotHost } from './automation-list-bot-host'
import { automationProjectName, type AutomationListRow } from './automation-list-row-identity'
import type { AutomationListViewItem } from './automation-list-view'
import { useAutomationProjectGroupFolds } from './use-automation-project-group-folds'
import { groupAutomationListItemsByProject } from './automation-list-groups'
import {
  automationRowHostLabel,
  externalAutomationHostLabel,
  hasMultipleAutomationHosts
} from './automation-list-host'

const EMPTY_HOST_LABELS: ReadonlyMap<string, string> = new Map()

/** Project groups and whether the list needs a Host column. */
export function useAutomationListGroups({
  sortedListItems,
  needsMigration,
  repoForRow,
  repoMap,
  desktopAliasEnvironmentId,
  hostLabelById = EMPTY_HOST_LABELS
}: {
  sortedListItems: readonly AutomationListViewItem[]
  needsMigration?: (row: AutomationListRow) => boolean
  repoForRow?: (row: AutomationListRow) => Repo | undefined
  repoMap: ReadonlyMap<string, Repo>
  desktopAliasEnvironmentId: string | null
  hostLabelById?: ReadonlyMap<string, string>
}) {
  const t = useTranslate()
  const bots = useBots()
  const projects = useAppStoreKey('projects')
  const groups = useMemo(() => {
    const projectNames = new Map(projects.map((project) => [project.id, project.displayName]))
    const boundBots = bots
      .filter((bot) => bot.projectId)
      .map((bot) => ({
        bot,
        host: automationListBotHost(bot.hostId, desktopAliasEnvironmentId)
      }))
    return groupAutomationListItemsByProject(sortedListItems, (item) => {
      if (item.kind !== 'local') {
        return null
      }
      const { row } = item
      const { automation } = row
      const botId = automation.bot?.botId
      const id =
        getAutomationRunProjectId(automation) ||
        (botId &&
          boundBots.find(({ bot, host }) => bot.id === botId && rowOnBotHost(row, host))?.bot
            .projectId)
      if (!id) {
        return null
      }
      const repo = repoForRow ? repoForRow(row) : repoMap.get(getAutomationRunRepoId(automation))
      const label =
        projectNames.get(id) ??
        automationProjectName(automation, repo, repoMap, Boolean(needsMigration?.(row)))
      return { id, label }
    })
  }, [
    bots,
    desktopAliasEnvironmentId,
    needsMigration,
    projects,
    repoForRow,
    repoMap,
    sortedListItems
  ])
  const showHost = useMemo(
    () =>
      hasMultipleAutomationHosts(
        sortedListItems.map((item) =>
          item.kind === 'local'
            ? automationRowHostLabel(
                item.row,
                repoForRow
                  ? repoForRow(item.row)
                  : repoMap.get(getAutomationRunRepoId(item.row.automation)),
                hostLabelById
              )
            : externalAutomationHostLabel(item.entry, t)
        )
      ),
    [hostLabelById, repoForRow, repoMap, sortedListItems, t]
  )
  const groupFolds = useAutomationProjectGroupFolds(groups)
  const visibleItems = useMemo(
    () => groups.flatMap((group) => (groupFolds.collapsedIds.has(group.id) ? [] : group.items)),
    [groupFolds.collapsedIds, groups]
  )
  const rowKeys = useMemo(
    () => visibleItems.filter((item) => item.kind === 'local').map((item) => item.id),
    [visibleItems]
  )
  return { groups, showHost, groupFolds, visibleItems, rowKeys }
}
