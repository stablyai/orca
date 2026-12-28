// The list's rows under the chosen grouping: group headings, then the rows of the groups left open.
import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { botRefKey } from '@/lib/bot-hosts'
import { recomputeOn } from '@/lib/recompute-on'
import { useAppStore } from '@/store'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { useActivityInboxDayLabel } from './activity-inbox-day-label'
import {
  groupActivityInboxRows,
  type ActivityInboxGroup,
  type ActivityInboxGroupSource
} from './activity-inbox-grouping'
import { activityChipKey } from './activity-source-filter'
import { activitySourceKeys, parseHostedSourceId } from './activity-source-keys'
import { activitySourceLabel } from './activity-source-label'

export type ActivityInboxHeading = {
  kind: 'group'
  key: string
  group: ActivityInboxGroup<ActivityInboxEntry>
  collapsed: boolean
}
export type ActivityInboxListRow = ActivityInboxEntry | ActivityInboxHeading

/** A pane keeps its leaf when it moves to another tab. */
const paneLeaf = (paneKey: string): string => paneKey.slice(paneKey.lastIndexOf(':') + 1)

const sourceKeyId = (key: string): string => parseHostedSourceId(key.slice(key.indexOf(':') + 1)).id

function groupSourceOf(entry: ActivityInboxEntry): ActivityInboxGroupSource {
  const bot = entry.bot ? { id: botRefKey(entry.bot), name: entry.bot.name } : null
  if (entry.kind !== 'agent') {
    return { projectKey: null, at: entry.at, bot }
  }
  const { thread } = entry
  const { id: worktreeId, hostId, runtimeOwnerEnvironmentId } = thread.worktree
  const origin = { worktreeId, hostId, runtimeOwnerEnvironmentId, bot: null }
  return {
    projectKey: activityChipKey(
      activitySourceKeys(useAppStore.getState(), [], origin).path,
      'project'
    ),
    at: entry.at,
    session: { id: paneLeaf(thread.paneKey), name: thread.paneTitle },
    bot
  }
}

export function useActivityInboxGroups(entries: readonly ActivityInboxEntry[]): {
  rows: readonly ActivityInboxListRow[]
  /** The entries on screen, in list order: what keys and picks act on. */
  openEntries: readonly ActivityInboxEntry[]
} {
  const t = useTranslate()
  const groupBy = useAppStoreKey('activityInboxGroupBy')
  const collapsedKeys = useAppStoreKey('agentsCollapsedGroups')
  const repos = useAppStoreKey('repos')
  const projectGroups = useAppStoreKey('projectGroups')
  const sshNames = useAppStoreKey('sshTargetLabels')
  const servers = useAppStoreKey('runtimeEnvironments')
  const worktreeRows = useAppStoreKey('worktreesByRepo')
  const detectedRows = useAppStoreKey('detectedWorktreesByRepo')
  const folders = useAppStoreKey('folderWorkspaces')
  const dayLabel = useActivityInboxDayLabel()

  const groups = useMemo(() => {
    if (groupBy === 'none') {
      return null
    }
    // Named once per project: many rows share one.
    const names = new Map<string, string>()
    const project = (key: string): string => {
      const name =
        names.get(key) ??
        activitySourceLabel(useAppStore.getState(), [], key) ??
        // Until the row's host lists its copy, another host's still names the project.
        repos.find((repo) => key.startsWith('repo:') && repo.id === sourceKeyId(key))
          ?.displayName ??
        t('activityInbox.groupUnknownWorkspace', 'Unknown workspace')
      names.set(key, name)
      return name
    }
    return recomputeOn(
      [projectGroups, worktreeRows, detectedRows, folders, sshNames, servers],
      () =>
        groupActivityInboxRows(entries, groupBy, groupSourceOf, {
          project,
          day: dayLabel,
          noWorkspace: t('activityInbox.groupNoWorkspace', 'No workspace')
        })
    )
  }, [
    entries,
    groupBy,
    repos,
    projectGroups,
    worktreeRows,
    detectedRows,
    folders,
    sshNames,
    servers,
    dayLabel,
    t
  ])

  return useMemo(() => {
    if (!groups) {
      return { rows: entries, openEntries: entries }
    }
    const rows: ActivityInboxListRow[] = []
    const openEntries: ActivityInboxEntry[] = []
    for (const group of groups) {
      const collapsed = collapsedKeys.has(group.key)
      rows.push({ kind: 'group', key: group.key, group, collapsed })
      if (!collapsed) {
        rows.push(...group.items)
        openEntries.push(...group.items)
      }
    }
    return { rows, openEntries }
  }, [groups, entries, collapsedKeys])
}
