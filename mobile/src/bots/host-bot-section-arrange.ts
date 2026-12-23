import {
  arrangeBotSidebarEntries,
  DEFAULT_BOT_SIDEBAR_VIEW
} from '../../../src/shared/bots/bot-sidebar-view'
import type { BotsListEndLine } from '../worktree/workspace-list/workspace-list-types'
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
  const pinnedOnlyEmptyLine: BotsListEndLine | null =
    !searching && total > 0 && view.pinnedOnly && arranged.length === 0 && !loading
      ? {
          key: 'pinned-only-empty',
          text: drawn.some(isPinned)
            ? t('bots.options.noneMatch', 'No bots match these filters.')
            : t('bots.options.noPinned', 'No pinned bots.'),
          action: {
            kind: 'show-all-bots',
            label: t('bots.options.showAll', 'Show all bots')
          }
        }
      : null
  return { arranged, pausedMatches, pinnedOnlyHiddenMatches, pinnedOnlyEmptyLine }
}
