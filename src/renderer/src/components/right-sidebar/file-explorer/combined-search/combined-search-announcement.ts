import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { CombinedSearchRowModel } from './combined-search-rows'

export function formatFileOptionAriaLabel(
  t: Translate,
  {
    name,
    folder,
    count,
    collapsed
  }: { name: string; folder: string; count: number; collapsed: boolean }
): string {
  if (folder) {
    return collapsed
      ? t(
          'fileExplorer.combinedSearch.fileOptionCollapsedWithFolder',
          '{{name}}, {{folder}}, {{count}} matches, collapsed',
          {
            name,
            folder,
            count,
            defaultValue_one: '{{name}}, {{folder}}, {{count}} match, collapsed'
          }
        )
      : t(
          'fileExplorer.combinedSearch.fileOptionExpandedWithFolder',
          '{{name}}, {{folder}}, {{count}} matches, expanded',
          {
            name,
            folder,
            count,
            defaultValue_one: '{{name}}, {{folder}}, {{count}} match, expanded'
          }
        )
  }
  return collapsed
    ? t(
        'fileExplorer.combinedSearch.fileOptionCollapsed',
        '{{name}}, {{count}} matches, collapsed',
        {
          name,
          count,
          defaultValue_one: '{{name}}, {{count}} match, collapsed'
        }
      )
    : t('fileExplorer.combinedSearch.fileOptionExpanded', '{{name}}, {{count}} matches, expanded', {
        name,
        count,
        defaultValue_one: '{{name}}, {{count}} match, expanded'
      })
}

export type CombinedSearchAnnouncement = {
  /** One per settled scan and outcome, so equal text from two scans is still announced. */
  key: string
  message: string
}

function textOutcomeMessage(model: CombinedSearchRowModel): string | null {
  for (let index = 0; index < model.count; index += 1) {
    const row = model.getRow(index)
    if (!row) {
      continue
    }
    if (row.type === 'no-results') {
      return translate('fileExplorer.combinedSearch.noResults', 'No results')
    }
    if (row.type === 'error' && row.section === 'text') {
      return row.message
    }
    if (row.type === 'refine' && row.section === 'text') {
      return translate('fileExplorer.combinedSearch.refine', 'Too many matches')
    }
    if (row.type === 'empty' && row.section === 'text') {
      return translate('fileExplorer.combinedSearch.noMatches', 'No matches')
    }
    if (row.type === 'section' && row.section === 'text' && row.count) {
      const matchCount = Number.parseInt(row.count, 10)
      return row.count.endsWith('+')
        ? translate(
            'fileExplorer.combinedSearch.textMatchCountTruncated',
            '{{count}}+ text matches',
            { count: matchCount }
          )
        : translate('fileExplorer.combinedSearch.textMatchCount', '{{count}} text matches', {
            count: matchCount,
            defaultValue_one: '{{count}} text match'
          })
    }
  }
  return null
}

/**
 * What the polite live region says once a text scan's outcome is on screen: after the deferred rows
 * arrive and after names settle, so "No matches" and "No results" are told apart. Typing, debounce
 * and pending never announce.
 */
export function getCombinedSearchAnnouncement({
  settledGeneration,
  textQueryActive,
  textPending,
  deferredLagging,
  deferredIsLive,
  namesSettled,
  model
}: {
  settledGeneration: number
  textQueryActive: boolean
  textPending: boolean
  deferredLagging: boolean
  deferredIsLive: boolean
  namesSettled: boolean
  model: CombinedSearchRowModel
}): CombinedSearchAnnouncement | null {
  if (settledGeneration === 0 || !textQueryActive || textPending || deferredLagging) {
    return null
  }
  if (!namesSettled) {
    return null
  }
  const message = textOutcomeMessage(model)
  if (message === null) {
    return null
  }
  // A result outcome must be the live generation's own; a message (notice or error) carries no rows.
  const isMessageOutcome = !deferredIsLive
  if (isMessageOutcome && !hasTextMessageRow(model)) {
    return null
  }
  return { key: `${settledGeneration}:${message}`, message }
}

function hasTextMessageRow(model: CombinedSearchRowModel): boolean {
  for (let index = 0; index < model.count; index += 1) {
    const row = model.getRow(index)
    if (row?.type === 'error' && row.section === 'text') {
      return true
    }
  }
  return false
}
