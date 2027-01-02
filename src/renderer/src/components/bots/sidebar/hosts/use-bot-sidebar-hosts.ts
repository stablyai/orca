import { useCallback, useLayoutEffect, useMemo, useSyncExternalStore } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useTranslate } from '@/i18n/use-translate'
import { readBotListsRead, subscribeToBotLists } from '@/lib/bot-lists-read'
import { useSidebarHostScopeOptions } from '@/components/sidebar/worktree-list/controls/use-sidebar-host-scope-options'
import type { SidebarHostOption } from '@/components/sidebar/worktree-list/controls/sidebar-host-options'
import {
  getTranslatedExecutionHostLabel,
  translateHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-label'
import {
  isSharedBotHost,
  useSharedBotHosts
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { VisibleWorkspaceHostIds } from '#shared/ui-chrome/ui-chrome-types'
import {
  botSidebarHostOptions,
  type HostedEntry
} from '#shared/bots/sidebar/bot-sidebar-host-filter'
import {
  arrangeBotHostSections,
  deriveBotSidebarHostTabs,
  resolveBotSidebarHostPresentation,
  resolveCanonicalBotHostId,
  resolveEffectiveBotVisibleHostIds,
  selectBotHostFilterPill,
  type BotHostHeaderRow,
  type BotSidebarHostItem,
  type BotSidebarHostPresentation
} from '#shared/bots/sidebar/bot-sidebar-host-grouping'
import type { BotSidebarSortBy } from '#shared/bots/sidebar/bot-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { FolderRow } from '../../folders/bot-sidebar-folders'
import type { BotSidebarSelectionEntry } from '../ordering/use-bot-sidebar-selection'
import type { BotHostOriginBadgeInfo } from './BotHostOriginBadge'

const EMPTY_COLLAPSED_GROUPS: ReadonlySet<string> = new Set()

type BotHostScopeInfo = {
  readonly botHostOptions: readonly SidebarHostOption[]
  readonly allHosts: readonly BotSidebarHostItem[]
  readonly availableHosts: readonly BotSidebarHostItem[]
  readonly effectiveVisibleHostIds: VisibleWorkspaceHostIds
  readonly isShared: (hostId: ExecutionHostId) => boolean
}

/** Shared host derivation and stale-filter fallback for Bots options menu, quick filter bar, and list. */
export function useBotHostScopeInfo(entries: readonly HostedEntry[]): BotHostScopeInfo {
  const t = useTranslate()
  const anyShared = useSharedBotHosts().length > 0
  const { hostOptions } = useSidebarHostScopeOptions()
  const visibleHostIds = useAppStoreKey('botsVisibleHostIds')
  const listsRead = useSyncExternalStore(subscribeToBotLists, readBotListsRead, readBotListsRead)

  const isShared = useCallback(
    (hostId: ExecutionHostId): boolean => anyShared && isSharedBotHost(hostId),
    [anyShared]
  )

  const botHostOptions = useMemo(
    () => botSidebarHostOptions(hostOptions, entries, isShared),
    [hostOptions, entries, isShared]
  )

  const allHosts = useMemo<BotSidebarHostItem[]>(
    () =>
      hostOptions.map((option) => ({
        id: option.id,
        label: translateHostDisplayLabel(option, t),
        detail: option.detail,
        isDefaultLocalLabel: option.isDefaultLocalLabel,
        kind: option.kind,
        health: option.health,
        aliasHostIds: option.aliasHostIds,
        mergedIntoHostId: option.mergedIntoHostId
      })),
    [hostOptions, t]
  )

  const availableHosts = useMemo(
    () =>
      deriveBotSidebarHostTabs({
        hosts: allHosts,
        entries,
        isShared,
        fallbackLabelOf: (hostId) => getTranslatedExecutionHostLabel(hostId, t)
      }),
    [allHosts, entries, isShared, t]
  )

  const effectiveVisibleHostIds = useMemo(
    () => resolveEffectiveBotVisibleHostIds(visibleHostIds, availableHosts, { listsRead }),
    [visibleHostIds, availableHosts, listsRead]
  )

  return { botHostOptions, allHosts, availableHosts, effectiveVisibleHostIds, isShared }
}

export type BotSidebarHostsController = BotHostScopeInfo & {
  readonly presentation: BotSidebarHostPresentation
  readonly selectHost: (hostId: ExecutionHostId | null) => void
  readonly hostBadgeOf: (entry: HostedEntry) => BotHostOriginBadgeInfo | null
  readonly sharedSectionLabel: string
  readonly fallbackLabelOf: (hostId: ExecutionHostId) => string
}

/** Coordinates Bots quick host filter, collapsible host sections, and subtle origin badges. */
export function useBotSidebarHosts(args: {
  readonly entries: readonly HostedEntry[]
  readonly sortBy: BotSidebarSortBy
  readonly isSearching: boolean
  readonly isScopedWindow: boolean
}): BotSidebarHostsController {
  const t = useTranslate()
  const scope = useBotHostScopeInfo(args.entries)
  const { allHosts, availableHosts, effectiveVisibleHostIds, isShared } = scope
  const scopedWindow = args.isScopedWindow || isPairedWebClientWindow()
  const presentation = useMemo(
    () =>
      resolveBotSidebarHostPresentation({
        availableHosts,
        effectiveVisibleHostIds,
        sortBy: args.sortBy,
        isSearching: args.isSearching,
        isScopedWindow: scopedWindow
      }),
    [availableHosts, effectiveVisibleHostIds, args.sortBy, args.isSearching, scopedWindow]
  )

  const selectHost = useCallback(
    (hostId: ExecutionHostId | null) => {
      appStoreActions.setBotsVisibleHostIds(
        selectBotHostFilterPill(availableHosts, allHosts, hostId)
      )
    },
    [availableHosts, allHosts]
  )

  const localShort = t('bots.hosts.localShort', 'Local')
  const sharedSectionLabel = t('bots.hosts.sharedSection', 'Shared')
  const fallbackLabelOf = useCallback(
    (hostId: ExecutionHostId) => getTranslatedExecutionHostLabel(hostId, t),
    [t]
  )

  const badgeIndex = useMemo(() => {
    const labelCounts = new Map<string, number>()
    for (const host of availableHosts) {
      labelCounts.set(host.label, (labelCounts.get(host.label) ?? 0) + 1)
    }
    const byId = new Map<ExecutionHostId, BotHostOriginBadgeInfo>()
    for (const host of availableHosts) {
      const isLocal = host.id === LOCAL_EXECUTION_HOST_ID
      const label = isLocal && host.isDefaultLocalLabel ? localShort : host.label
      const duplicate = (labelCounts.get(host.label) ?? 0) > 1
      const title = duplicate && host.detail ? `${host.label} · ${host.detail}` : host.label
      byId.set(host.id, { label, title, isLocal })
    }
    return byId
  }, [availableHosts, localShort])

  const hostBadgeOf = useCallback(
    (entry: HostedEntry): BotHostOriginBadgeInfo | null => {
      const rawHostId = entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId
      if (isShared(rawHostId)) {
        return null
      }
      const canonical = resolveCanonicalBotHostId(rawHostId, allHosts)
      const known = badgeIndex.get(canonical)
      if (known) {
        return known
      }
      const isLocal = canonical === LOCAL_EXECUTION_HOST_ID
      const fullLabel = fallbackLabelOf(canonical)
      return {
        label: isLocal ? localShort : fullLabel,
        title: fullLabel,
        isLocal
      }
    },
    [isShared, allHosts, badgeIndex, fallbackLabelOf, localShort]
  )

  return {
    ...scope,
    presentation,
    selectHost,
    hostBadgeOf,
    sharedSectionLabel,
    fallbackLabelOf
  }
}

/** Unfolds a collapsed host section when revealing or renaming a bot inside it. */
export function useUnfoldRevealedBotHost(
  revealId: string | undefined,
  keepFolds: boolean,
  hostSectionById: ReadonlyMap<string, string> | undefined
): void {
  useLayoutEffect(() => {
    if (!revealId || keepFolds || !hostSectionById) {
      return
    }
    const hostKey = hostSectionById.get(revealId)
    if (hostKey && useAppStore.getState().collapsedGroups.has(hostKey)) {
      appStoreActions.toggleCollapsedGroup(hostKey)
    }
  }, [revealId, keepFolds, hostSectionById])
}

/** Wraps base sidebar rows in collapsible host sections and derives per-row host badge state. */
export function useBotHostGroupedRows(args: {
  readonly baseRows: readonly (BotSidebarSelectionEntry | FolderRow<BotSidebarSelectionEntry>)[]
  readonly baseEntries: readonly BotSidebarSelectionEntry[]
  readonly topCount: number
  readonly folderOf: (id: string) => unknown
  readonly hosts?: BotSidebarHostsController
}): {
  readonly rows: readonly (
    | BotSidebarSelectionEntry
    | FolderRow<BotSidebarSelectionEntry>
    | BotHostHeaderRow<BotSidebarSelectionEntry>
  )[]
  readonly entries: readonly BotSidebarSelectionEntry[]
  readonly hostBucketById: Map<string, string> | undefined
  readonly hostBucketIndexById: Map<string, number> | undefined
  readonly hostSectionById: Map<string, string> | undefined
  readonly sectionedOrder: string[] | undefined
  readonly hostBadgeFor: (entry: BotSidebarSelectionEntry) => BotHostOriginBadgeInfo | null
  readonly suppressHostOriginFor: (entry: BotSidebarSelectionEntry) => boolean
} {
  const { baseRows, baseEntries, topCount, folderOf, hosts } = args
  const groupByHost = hosts?.presentation.groupByHost === true
  const collapsedHostGroups = useAppStoreKeyWhen(
    groupByHost,
    'collapsedGroups',
    (collapsedGroups) => collapsedGroups,
    EMPTY_COLLAPSED_GROUPS
  )
  const hostSections = useMemo(
    () =>
      groupByHost && hosts
        ? arrangeBotHostSections<BotSidebarSelectionEntry, FolderRow<BotSidebarSelectionEntry>>({
            rows: baseRows,
            topCount,
            folderOf,
            hosts: hosts.allHosts,
            collapsedGroups: collapsedHostGroups,
            isShared: hosts.isShared,
            fallbackLabelOf: hosts.fallbackLabelOf,
            sharedSectionLabel: hosts.sharedSectionLabel
          })
        : null,
    [groupByHost, hosts, baseRows, topCount, folderOf, collapsedHostGroups]
  )
  const hostBadgeFor = useCallback(
    (entry: BotSidebarSelectionEntry): BotHostOriginBadgeInfo | null => {
      if (!hosts?.presentation.multiHostView) {
        return null
      }
      if (hosts.presentation.showFlatRowHostBadge || !hostSections?.hostSectionById.has(entry.id)) {
        return hosts.hostBadgeOf(entry)
      }
      return null
    },
    [hosts, hostSections]
  )
  const suppressHostOriginFor = useCallback(
    (entry: BotSidebarSelectionEntry): boolean =>
      hosts?.presentation.suppressRedundantHostBadge === true && hostBadgeFor(entry) === null,
    [hosts, hostBadgeFor]
  )
  return {
    rows: hostSections?.rows ?? baseRows,
    entries: hostSections?.visible ?? baseEntries,
    hostBucketById: hostSections?.hostBucketById,
    hostBucketIndexById: hostSections?.hostBucketIndexById,
    hostSectionById: hostSections?.hostSectionById,
    sectionedOrder: hostSections?.sectionedIds,
    hostBadgeFor,
    suppressHostOriginFor
  }
}
