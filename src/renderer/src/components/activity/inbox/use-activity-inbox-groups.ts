// The list's rows under the chosen grouping: group headings, then the rows of the groups left open.
import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { useTranslate } from '@/i18n/use-translate'
import { botRefKey } from '@/lib/bot-hosts'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getWorktreePathBasenameFromId } from '#shared/worktree/id'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { useActivityInboxDayLabel } from './activity-inbox-day-label'
import {
  groupActivityInboxRows,
  type ActivityInboxGroup,
  type ActivityInboxGroupSource
} from './activity-inbox-grouping'

export type ActivityInboxHeading = {
  kind: 'group'
  key: string
  group: ActivityInboxGroup<ActivityInboxEntry>
  collapsed: boolean
}
export type ActivityInboxListRow = ActivityInboxEntry | ActivityInboxHeading

/** A pane keeps its leaf when it moves to another tab. */
const paneLeaf = (paneKey: string): string => paneKey.slice(paneKey.lastIndexOf(':') + 1)

function groupSourceOf(entry: ActivityInboxEntry): ActivityInboxGroupSource {
  const bot = entry.bot ? { id: botRefKey(entry.bot), name: entry.bot.name } : null
  if (entry.kind !== 'agent') {
    return { worktreeId: null, at: entry.at, bot }
  }
  const { thread } = entry
  return {
    worktreeId: thread.worktree.id,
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
  const worktreeRows = useAppStore(selectWorktreesByRepo)
  const detectedRows = useAppStore(selectDetectedWorktreesByRepo)
  const folders = useAppStore(selectFolderWorkspaces)
  const dayLabel = useActivityInboxDayLabel()

  const groups = useMemo(() => {
    if (groupBy === 'none') {
      return null
    }
    const projects = new Map(repos.map((repo) => [repo.id, repo.displayName]))
    const workspaces = new Map<string, string>()
    for (const found of Object.values(detectedRows)) {
      for (const worktree of found.worktrees) {
        workspaces.set(worktree.id, worktree.displayName)
      }
    }
    for (const worktree of Object.values(worktreeRows).flat()) {
      workspaces.set(worktree.id, worktree.displayName)
    }
    for (const folder of folders) {
      workspaces.set(folderWorkspaceKey(folder.id), folder.name)
    }
    return groupActivityInboxRows(entries, groupBy, groupSourceOf, {
      project: (repoId) => projects.get(repoId),
      workspace: (id) =>
        workspaces.get(id) ??
        (parseWorkspaceKey(id)?.type === 'folder' ? null : getWorktreePathBasenameFromId(id)) ??
        t('activityInbox.groupUnknownWorkspace', 'Unknown workspace'),
      day: dayLabel,
      noWorkspace: t('activityInbox.groupNoWorkspace', 'No workspace')
    })
  }, [entries, groupBy, repos, worktreeRows, detectedRows, folders, dayLabel, t])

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
