import { useCallback, useMemo, useState } from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import {
  activitySourceKindOf,
  withActivitySourcesShown
} from '#shared/agent-status/presentation/activity-hidden-sources'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import {
  ACTIVITY_SOURCE_KEY_FIELDS,
  activitySourceKeyReader,
  activitySourceKeys,
  type ActivitySourceKeyReader,
  type ActivitySourceOrigin
} from './activity-source-keys'
import { ACTIVITY_SOURCE_LABEL_FIELDS, activitySourceLabel } from './activity-source-label'
import {
  activityEntryOrigin,
  filterActivityBySource,
  isActivityOwnerRequest
} from './activity-source-filter'
import { namedActivityRow } from './activity-source-rows'
import { activitySourceChips, type ActivitySourceNaming } from './activity-source-tree'

const pickFields = <T>(fields: T): T => fields

export function useActivitySourceKeyReader(): ActivitySourceKeyReader {
  const catalog = useAppStoreFields(ACTIVITY_SOURCE_KEY_FIELDS, pickFields)
  return useMemo(() => activitySourceKeyReader(catalog), [catalog])
}

export function useActivitySourceNaming(bots: readonly Bot[]): ActivitySourceNaming {
  const t = useTranslate()
  const state = useAppStoreFields(ACTIVITY_SOURCE_LABEL_FIELDS, pickFields)
  return useMemo(() => {
    const session = t('activityInbox.sources.session', 'Agent session')
    return {
      label: (key) =>
        activitySourceLabel(state, bots, key) ??
        (activitySourceKindOf(key) === 'session' ? session : null),
      unknown: t('activityInbox.sources.unknown', 'No longer in Orca')
    }
  }, [state, bots, t])
}

export function useActivitySourceFilter(rows: readonly ActivityInboxEntry[], bots: readonly Bot[]) {
  const t = useTranslate()
  const hiddenKeys = useAppStoreKey('activityInboxHiddenSources')
  const level = useAppStoreKey('activityInboxSourceLevel')
  const [picked, setSelected] = useState<string | null>(null)
  const hidden = useMemo(() => new Set(hiddenKeys), [hiddenKeys])
  const read = useActivitySourceKeyReader()
  const naming = useActivitySourceNaming(bots)

  const listed = useMemo(
    () =>
      rows.flatMap((row) => {
        const origin = row.gone || row.openedOnly ? null : activityEntryOrigin(row)
        return origin ? [namedActivityRow(read(origin), row, t)] : []
      }),
    [rows, read, t]
  )
  const chips = useMemo(
    () => activitySourceChips(listed, hidden, level, naming),
    [listed, hidden, level, naming]
  )
  // A pick whose chip is gone, or shown no longer, is dropped, so it can't narrow unseen.
  const selected = chips.length > 1 && chips.some((chip) => chip.key === picked) ? picked : null
  if (picked !== selected) {
    setSelected(null)
  }

  const apply = useCallback(
    <T>(
      list: readonly T[],
      originOf: (row: T) => ActivitySourceOrigin | null,
      isOwnerRequest: (row: T) => boolean = () => false
    ): T[] =>
      filterActivityBySource(
        list,
        (row) => {
          const origin = originOf(row)
          return origin && activitySourceKeys(useAppStore.getState(), bots, read, origin).path
        },
        hidden,
        level,
        selected,
        isOwnerRequest
      ),
    [read, bots, hidden, level, selected]
  )
  const setShown = useCallback(
    (keys: readonly string[], shown: boolean) =>
      appStoreActions.setActivityInboxHiddenSources(
        withActivitySourcesShown(useAppStore.getState().activityInboxHiddenSources, keys, shown)
      ),
    []
  )
  const showAll = useCallback(() => {
    setSelected(null)
    appStoreActions.setActivityInboxHiddenSources([])
  }, [])

  const shown = useMemo(
    () => apply(rows, activityEntryOrigin, isActivityOwnerRequest),
    [apply, rows]
  )

  return {
    rows: listed,
    bots,
    read,
    naming,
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
    apply
  }
}

export type ActivitySourceFilter = ReturnType<typeof useActivitySourceFilter>
