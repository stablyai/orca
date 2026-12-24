import {
  arrangeBotSidebarEntries,
  DEFAULT_BOT_SIDEBAR_VIEW
} from '../../../src/shared/bots/bot-sidebar-view'
import type {
  BotsListEndLine,
  WorkspaceListItem
} from '../worktree/workspace-list/workspace-list-types'
import type { Translate } from '../i18n/mobile-i18n'
import type { DrawnBotEntry } from './host-bot-entries'
import type { HostBotListing } from './host-bot-listing'

export type ArrangedMobileHostBots = {
  arranged: DrawnBotEntry[]
  pausedMatches: number
  pinnedOnlyHiddenMatches: number
  pinnedOnlyEmptyLine: BotsListEndLine | null
}

/** Applies the paired host's Bot options (and phone-local overrides) to drawn bot rows. */
export function arrangeMobileHostBots(args: {
  local: HostBotListing | undefined
  drawn: readonly DrawnBotEntry[]
  total: number
  searching: boolean
  loading: boolean
  showPaused?: boolean
  ignorePinnedOnly?: boolean
  t: Translate
}): ArrangedMobileHostBots {
  const { local, drawn, total, searching, loading, showPaused, ignorePinnedOnly, t } = args
  const saved = local?.kind === 'listed' ? local.view : DEFAULT_BOT_SIDEBAR_VIEW
  const pinnedKeys =
    local?.kind === 'listed' && local.pinnedKeys?.length ? new Set(local.pinnedKeys) : null
  const baseView = ignorePinnedOnly && saved.pinnedOnly ? { ...saved, pinnedOnly: false } : saved
  const view = searching && showPaused ? { ...baseView, hidePausedBots: false } : baseView
  const isPinned = (drawnEntry: DrawnBotEntry): boolean =>
    pinnedKeys !== null && drawnEntry.entryKey !== undefined && pinnedKeys.has(drawnEntry.entryKey)
  const pinVisible = (drawnEntry: DrawnBotEntry): boolean =>
    !view.pinnedOnly || isPinned(drawnEntry)
  const passesOtherFilters = (drawnEntry: DrawnBotEntry): boolean =>
    drawnEntry.entry.kind !== 'bot' ||
    ((!view.hidePausedBots || !drawnEntry.entry.bot.paused) &&
      (!view.hideSleepingBots || !drawnEntry.activity.asleep))
  const arranged = arrangeBotSidebarEntries(
    drawn.map((entry) => ({ ...entry.entry, drawn: entry })),
    view,
    ({ drawn: entry }) => entry.activity,
    pinnedKeys ? ({ drawn: entry }) => isPinned(entry) : undefined
  ).map(({ drawn: entry }) => entry)
  // Count only paused matches that pass the pin filter, since Show paused clears only hidePausedBots.
  const pausedMatches =
    searching && view.hidePausedBots
      ? drawn.filter(
          (drawnEntry) =>
            drawnEntry.entry.kind === 'bot' && drawnEntry.entry.bot.paused && pinVisible(drawnEntry)
        ).length
      : 0
  const pinnedOnlyHiddenMatches =
    searching && view.pinnedOnly ? drawn.filter((drawnEntry) => !pinVisible(drawnEntry)).length : 0
  const pinnedOnlyEmptyLine = buildPinnedOnlyEmptyLine({
    searching,
    total,
    arrangedCount: arranged.length,
    loading,
    savedPinnedOnly: saved.pinnedOnly,
    viewPinnedOnly: view.pinnedOnly,
    hasPinned: drawn.some(isPinned),
    hasUnpinnedPassingOtherFilters: drawn.some(
      (drawnEntry) => !isPinned(drawnEntry) && passesOtherFilters(drawnEntry)
    ),
    t
  })
  return { arranged, pausedMatches, pinnedOnlyHiddenMatches, pinnedOnlyEmptyLine }
}

function buildPinnedOnlyEmptyLine(args: {
  searching: boolean
  total: number
  arrangedCount: number
  loading: boolean
  savedPinnedOnly: boolean
  viewPinnedOnly: boolean
  hasPinned: boolean
  hasUnpinnedPassingOtherFilters: boolean
  t: Translate
}): BotsListEndLine | null {
  const {
    searching,
    total,
    arrangedCount,
    loading,
    savedPinnedOnly,
    viewPinnedOnly,
    hasPinned,
    hasUnpinnedPassingOtherFilters,
    t
  } = args
  if (searching || total === 0 || arrangedCount > 0 || loading || !savedPinnedOnly) {
    return null
  }
  const showAllAction = {
    kind: 'show-all-bots' as const,
    label: t('bots.options.showAll', 'Show all bots')
  }
  if (viewPinnedOnly && !hasPinned) {
    return {
      key: 'pinned-only-empty',
      text: t('bots.options.noPinned', 'No pinned bots.'),
      action: showAllAction
    }
  }
  if (viewPinnedOnly && hasUnpinnedPassingOtherFilters) {
    return {
      key: 'pinned-only-empty',
      text: t('bots.options.noneMatch', 'No bots match these filters.'),
      action: showAllAction
    }
  }
  // Keep filter-empty feedback when lifting Pinned only still leaves every bot hidden by other filters.
  return {
    key: 'filtered-empty',
    text: t('bots.options.noneMatch', 'No bots match these filters.')
  }
}

/** Each bot or group after the first draws the divider above it. */
export function withBotDividers(
  entries: readonly DrawnBotEntry[]
): { entry: DrawnBotEntry; items: WorkspaceListItem[] }[] {
  return entries.map((entry, index) => ({
    entry,
    items: entry.items.map((item, at) =>
      index > 0 && at === 0
        ? { row: item.row, view: { ...item.view, botDivider: true as const } }
        : item
    )
  }))
}

/** The Paused section's header: how many, the first few faces, and what they need. */
export function pausedHeader(paused: readonly DrawnBotEntry[], open: boolean): WorkspaceListItem {
  const first = paused[0].items[0]
  return {
    // The row it borrows is never drawn; not active, so the list's scroll never targets it.
    row: { ...first.row, isActive: false },
    view: {
      sectionListKey: 'bots-paused',
      botsPaused: {
        count: paused.length,
        open,
        faces: paused.slice(0, 3).flatMap(({ items }) => {
          const facts = items[0]?.view.botFacts
          return facts ? [{ id: facts.botId, avatar: facts.avatar }] : []
        }),
        needs: paused.flatMap(({ preview }) => (preview ? [preview.needs] : []))
      }
    }
  }
}

export function pausedMatchesLine(count: number, t: Translate): string {
  return count === 1
    ? t('bots.search.pausedMatches_one', '{{count}} paused match', { count })
    : t('bots.search.pausedMatches_other', '{{count}} paused matches', { count })
}
