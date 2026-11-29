import { createComposerUsageChoiceStore } from '../composer-usage/composer-usage-choice-store'

export const TABLET_USAGE_RAIL_KEY = 'orca:tabletUsageRail'

const store = createComposerUsageChoiceStore<'expanded' | 'collapsed'>(
  TABLET_USAGE_RAIL_KEY,
  (raw: string | null | undefined) => (raw === 'collapsed' ? 'collapsed' : 'expanded'),
  'Tablet usage rail'
)

const compactStore = createComposerUsageChoiceStore<'expanded' | 'collapsed'>(
  'orca:compactUsageRail',
  (raw) => (raw === 'collapsed' ? 'collapsed' : 'expanded'),
  'Compact usage rail'
)

export function setTabletUsageRailExpanded(expanded: boolean, compact: boolean): void {
  const preference = compact ? compactStore : store
  preference.set(expanded ? 'expanded' : 'collapsed')
}

export function useTabletUsageRailExpanded(compact: boolean): boolean {
  const preference = compact ? compactStore : store
  return preference.use() === 'expanded'
}
