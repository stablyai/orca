// Activity's source filter: the persisted hidden projects and sessions, shared by every window, and the
// source chip picked here.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import type { Bot } from '#shared/bot-types'
import { withActivitySourceShown } from '#shared/agent-status/presentation/activity-hidden-sources'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import {
  currentActivitySourceKeys,
  readActivitySessionRootsVersion,
  requestActivitySessionRoots,
  subscribeActivitySessionRoots
} from './activity-session-roots'
import {
  activitySourceKeys,
  type ActivitySourceKeys,
  type ActivitySourceOrigin
} from './activity-source-keys'
import { activityEntryOrigin, filterActivityBySource } from './activity-source-filter'
import { activityRowChats, namedActivityRow, namedActivitySourceTree } from './activity-source-rows'
import { activitySourceChips } from './activity-source-tree'

export function useActivitySourceFilter(
  /** The rows the other filters leave, which the counts are of. */
  rows: readonly ActivityInboxEntry[],
  bots: readonly Bot[],
  /** Changes when a workspace's bot can, as the rows' own bots do. */
  botLineage: unknown
) {
  const t = useTranslate()
  const hiddenKeys = useAppStoreKey('activityInboxHiddenSources')
  const repos = useAppStoreKey('repos')
  const groups = useAppStoreKey('projectGroups')
  const sshNames = useAppStoreKey('sshTargetLabels')
  const servers = useAppStoreKey('runtimeEnvironments')
  const level = useAppStoreKey('activityInboxSourceLevel')
  const [picked, setSelected] = useState<string | null>(null)
  // A chat's root arriving from its host changes its key.
  const rootsVersion = useSyncExternalStore(
    subscribeActivitySessionRoots,
    readActivitySessionRootsVersion
  )
  const hidden = useMemo(
    () => recomputeOn([rootsVersion], () => new Set(currentActivitySourceKeys(hiddenKeys))),
    [hiddenKeys, rootsVersion]
  )
  useEffect(() => requestActivitySessionRoots(activityRowChats(rows)), [rows])

  // One lookup per origin: every render reads each row's keys several times.
  const cache = useMemo(
    () =>
      recomputeOn(
        [bots, repos, groups, botLineage, rootsVersion],
        () => new Map<string, ActivitySourceKeys>()
      ),
    [bots, repos, groups, botLineage, rootsVersion]
  )
  const originKeys = useCallback(
    (origin: ActivitySourceOrigin): ActivitySourceKeys => {
      const known = origin.bot === undefined ? '?' : (origin.bot?.id ?? '')
      const id = `${origin.hostId ?? ''}\0${origin.runtimeOwnerEnvironmentId ?? ''}\0${origin.worktreeId}\0${known}\0${origin.session ?? ''}`
      let keys = cache.get(id)
      if (!keys) {
        keys = activitySourceKeys(useAppStore.getState(), bots, origin)
        cache.set(id, keys)
      }
      return keys
    },
    [cache, bots]
  )
  const listed = useMemo(
    () =>
      rows.flatMap((row) => {
        const origin = row.gone || row.openedOnly ? null : activityEntryOrigin(row)
        return origin ? [namedActivityRow(originKeys(origin), row, t)] : []
      }),
    [rows, originKeys, t]
  )
  const unknown = t('activityInbox.sources.unknown', 'No longer in Orca')
  const session = t('activityInbox.sources.session', 'Agent session')
  const tree = useMemo(
    // botLineage also changes with the workspace and folder rows the labels are read from.
    () =>
      recomputeOn([groups, botLineage, sshNames, servers], () =>
        namedActivitySourceTree(listed, hidden, level, bots, { unknown, session })
      ),
    [listed, hidden, level, bots, groups, botLineage, sshNames, servers, unknown, session]
  )
  const chips = useMemo(
    () => activitySourceChips(listed, tree, hidden, level),
    [listed, tree, hidden, level]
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
          return origin && originKeys(origin).path
        },
        hidden,
        level,
        selected
      ),
    [originKeys, hidden, level, selected]
  )
  const setShown = useCallback(
    (key: string, shown: boolean) =>
      appStoreActions.setActivityInboxHiddenSources(
        withActivitySourceShown(
          currentActivitySourceKeys(useAppStore.getState().activityInboxHiddenSources),
          key,
          shown
        )
      ),
    []
  )
  const showAll = useCallback(() => {
    setSelected(null)
    appStoreActions.setActivityInboxHiddenSources([])
  }, [])

  const shown = useMemo(() => apply(rows, activityEntryOrigin), [apply, rows])

  return {
    tree,
    shown,
    chips,
    chipTotal: chips.reduce((total, chip) => total + chip.count, 0),
    hidden,
    level,
    setLevel: appStoreActions.setActivityInboxSourceLevel,
    selected,
    setSelected,
    setShown,
    showAll,
    apply,
    /** Whether a hidden source or the picked chip leaves rows out now. */
    narrowed: shown.length < rows.length
  }
}

export type ActivitySourceFilter = ReturnType<typeof useActivitySourceFilter>
