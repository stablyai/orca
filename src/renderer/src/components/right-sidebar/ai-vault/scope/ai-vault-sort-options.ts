import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  AiVaultSearchSort,
  AiVaultSort,
  AiVaultSortDirection
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'

export type AiVaultSortOption<Value extends string> = { value: Value; label: string }

export type AiVaultSortMenu<Value extends string> = {
  options: readonly AiVaultSortOption<Value>[]
  ariaLabel: (selectedLabel: string, directionLabel?: string) => string
}

export function aiVaultBrowseSortMenu(t: Translate = translate): AiVaultSortMenu<AiVaultSort> {
  return {
    options: [
      {
        value: 'updated',
        label: t('auto.components.right.sidebar.AiVaultPanelControls.lastUpdated', 'Last updated')
      },
      {
        value: 'created',
        label: t('auto.components.right.sidebar.AiVaultPanelControls.created', 'Created')
      },
      { value: 'name', label: t('sessionSearch.panel.sortName', 'Name') }
    ],
    ariaLabel: (selectedLabel, directionLabel) =>
      directionLabel
        ? t(
            'sessionSearch.panel.sortSessionsWithDirectionAriaLabel',
            'Sort sessions: {{value0}}, {{value1}}',
            { value0: selectedLabel, value1: directionLabel }
          )
        : t('sessionSearch.panel.sortSessionsAriaLabel', 'Sort sessions: {{value0}}', {
            value0: selectedLabel
          })
  }
}

/** The direction choices for `sort`, each sort's natural direction first. */
export function aiVaultBrowseSortDirectionOptions(
  sort: AiVaultSort,
  t: Translate = translate
): readonly AiVaultSortOption<AiVaultSortDirection>[] {
  return sort === 'name'
    ? [
        { value: 'asc', label: t('sessionSearch.panel.sortAToZ', 'A to Z') },
        { value: 'desc', label: t('sessionSearch.panel.sortZToA', 'Z to A') }
      ]
    : [
        { value: 'desc', label: t('sessionSearch.panel.sortNewestFirst', 'Newest first') },
        { value: 'asc', label: t('sessionSearch.panel.sortOldestFirst', 'Oldest first') }
      ]
}

export function aiVaultSearchSortMenu(
  t: Translate = translate
): AiVaultSortMenu<AiVaultSearchSort> {
  return {
    options: [
      {
        value: 'relevance',
        label: t('sessionSearch.panel.sortRelevance', 'Most relevant')
      },
      { value: 'newest', label: t('sessionSearch.panel.sortNewest', 'Newest') }
    ],
    ariaLabel: (selectedLabel) =>
      t('sessionSearch.panel.sortResultsAriaLabel', 'Sort results: {{value0}}', {
        value0: selectedLabel
      })
  }
}
