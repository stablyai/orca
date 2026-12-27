// Activity's source filter: the persisted hidden projects and sessions, shared by every window, and the
// project chip picked here.
import { useCallback, useMemo, useState } from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import type { Bot } from '../../../../../shared/bot-types'
import { withActivitySourceShown } from '../../../../../shared/agent-status/presentation/activity-hidden-sources'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import {
  activitySourceKeys,
  type ActivitySourceKeys,
  type ActivitySourceOrigin
} from './activity-source-keys'
import {
  activityEntryOrigin,
  activitySourceTree,
  filterActivityBySource
} from './activity-source-filter'
import { activitySourceLabel } from './activity-source-label'

export function useActivitySourceFilter(
  /** The rows the other filters leave, which the counts are of. */
  rows: readonly ActivityInboxEntry[],
  bots: readonly Bot[],
  /** Changes when a workspace's bot can, as the rows' own bots do. */
  botLineage: unknown
) {
  const t = useTranslate()
  const hiddenKeys = useAppStoreKey('activityInboxHiddenSources')
  const hidden = useMemo(() => new Set(hiddenKeys), [hiddenKeys])
  const repos = useAppStoreKey('repos')
  const groups = useAppStoreKey('projectGroups')
  const worktrees = useAppStore(selectWorktreesByRepo)
  const folders = useAppStore(selectFolderWorkspaces)
  const [picked, setSelected] = useState<string | null>(null)

  // One lookup per workspace and bot: every render reads each row's keys several times.
  const cache = useMemo(
    () => recomputeOn([bots, repos, botLineage], () => new Map<string, ActivitySourceKeys>()),
    [bots, repos, botLineage]
  )
  const originKeys = useCallback(
    (origin: ActivitySourceOrigin): ActivitySourceKeys => {
      const known = origin.bot === undefined ? '?' : (origin.bot?.id ?? '')
      const id = `${origin.hostId ?? ''}\0${origin.worktreeId}\0${known}`
      let keys = cache.get(id)
      if (!keys) {
        keys = activitySourceKeys(useAppStore.getState(), bots, origin)
        cache.set(id, keys)
      }
      return keys
    },
    [cache, bots]
  )
  const keysOf = useCallback(
    (entry: ActivityInboxEntry): ActivitySourceKeys | null => {
      const origin = activityEntryOrigin(entry)
      return origin && originKeys(origin)
    },
    [originKeys]
  )
  const unknownLabel = t('activityInbox.sources.unknown', 'No longer in Orca')
  const tree = useMemo(() => {
    const state = useAppStore.getState()
    const listed = rows.flatMap((row) => (row.gone || row.openedOnly ? [] : (keysOf(row) ?? [])))
    // A hidden session with no row now still nests under its project.
    const emptyHidden = hiddenKeys.flatMap((key) =>
      key.startsWith('workspace:') ? originKeys({ worktreeId: key.slice('workspace:'.length) }) : []
    )
    return recomputeOn([groups, worktrees, folders], () =>
      activitySourceTree(
        listed,
        emptyHidden,
        hidden,
        (key) => activitySourceLabel(state, bots, key) ?? unknownLabel
      )
    )
  }, [rows, keysOf, originKeys, hiddenKeys, hidden, bots, groups, worktrees, folders, unknownLabel])

  const chips = useMemo(
    () =>
      tree.flatMap((project) => {
        if (hidden.has(project.key)) {
          return []
        }
        const count = project.sessions.reduce(
          (left, session) => (hidden.has(session.key) ? left - session.count : left),
          project.count
        )
        return count > 0 ? [{ ...project, count }] : []
      }),
    [tree, hidden]
  )
  // A pick whose chip is gone is dropped, so it can't narrow again later.
  const selected = chips.some((chip) => chip.key === picked) ? picked : null
  if (picked !== selected) {
    setSelected(null)
  }

  const apply = useCallback(
    <T>(list: readonly T[], originOf: (row: T) => ActivitySourceOrigin | null): T[] =>
      filterActivityBySource(
        list,
        (row) => {
          const origin = originOf(row)
          return origin && originKeys(origin)
        },
        hidden,
        selected
      ),
    [originKeys, hidden, selected]
  )
  const setShown = useCallback(
    (key: string, shown: boolean) =>
      appStoreActions.setActivityInboxHiddenSources(
        withActivitySourceShown(useAppStore.getState().activityInboxHiddenSources, key, shown)
      ),
    []
  )
  const showAll = useCallback(() => {
    setSelected(null)
    appStoreActions.setActivityInboxHiddenSources([])
  }, [])

  return {
    tree,
    chips,
    chipTotal: chips.reduce((total, chip) => total + chip.count, 0),
    hidden,
    selected,
    setSelected,
    setShown,
    showAll,
    apply,
    /** Whether a hidden source or the picked chip leaves rows out now. */
    narrowed: apply(rows, activityEntryOrigin).length < rows.length
  }
}
