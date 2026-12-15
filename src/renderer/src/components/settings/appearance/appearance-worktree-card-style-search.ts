import type { SettingsSearchEntry } from '../search/settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const WORKTREE_CARD_STYLE_SETTING_ID = 'appearance-worktree-card-style'

export const getWorktreeCardStyleEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate(
    'auto.components.settings.experimental.search.worktreeCardStyle.title',
    'Card style'
  ),
  description: translate(
    'auto.components.settings.experimental.search.worktreeCardStyle.description',
    'Choose how workspace cards look in the sidebar.'
  ),
  // Why: Appearance is long, so Cmd-J needs the row anchor to land on it.
  targetSectionId: WORKTREE_CARD_STYLE_SETTING_ID,
  keywords: [
    ...translateSearchKeyword(
      'auto.components.settings.experimental.search.newWorktreeCardStyle.card',
      'card'
    ),
    ...translateSearchKeyword(
      'auto.components.settings.experimental.search.newWorktreeCardStyle.cards',
      'cards'
    ),
    ...translateSearchKeyword(
      'auto.components.settings.experimental.search.newWorktreeCardStyle.worktree',
      'worktree'
    ),
    ...translateSearchKeyword(
      'auto.components.settings.experimental.search.newWorktreeCardStyle.worktrees',
      'worktrees'
    ),
    ...translateSearchKeyword(
      'auto.components.settings.experimental.search.newWorktreeCardStyle.metadata',
      'metadata'
    ),
    ...translateSearchKeyword(
      'auto.components.settings.experimental.search.newWorktreeCardStyle.status',
      'status'
    ),
    ...translateSearchKeyword(
      'auto.components.settings.experimental.search.newWorktreeCardStyle.menu',
      'menu'
    ),
    ...translateSearchKeyword('auto.components.settings.appearance.search.5bff6a2ef0', 'sidebar'),
    ...translateSearchKeyword(
      'auto.components.settings.ExperimentalPane.worktreeCardStyle.classic',
      'Classic'
    ),
    ...translateSearchKeyword('settings.appearance.worktreeCardStyle.prFocused', 'PR focused'),
    ...translateSearchKeyword('settings.appearance.worktreeCardStyle.minimal', 'Minimal')
  ]
}))
