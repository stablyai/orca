import type { SettingsSearchEntry } from '../search/settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const ROUNDED_WORKSPACE_CORNERS_SETTING_ID = 'appearance-rounded-workspace-corners'

export const getRoundedWorkspaceCornersEntries = createLocalizedCatalog(
  (): SettingsSearchEntry[] => [
    {
      title: translate(
        'settings.appearance.roundedWorkspaceCorners.title',
        'Rounded workspace corners'
      ),
      description: translate(
        'settings.appearance.roundedWorkspaceCorners.description',
        "Round the workspace card's outer corners. Turn off so the pane dividers and bottom border meet at right angles."
      ),
      targetSectionId: ROUNDED_WORKSPACE_CORNERS_SETTING_ID,
      keywords: [
        ...translateSearchKeyword(
          'settings.appearance.roundedWorkspaceCorners.keywords.continuous',
          'continuous'
        ),
        ...translateSearchKeyword(
          'settings.appearance.roundedWorkspaceCorners.keywords.square',
          'square'
        ),
        ...translateSearchKeyword(
          'settings.appearance.roundedWorkspaceCorners.keywords.border',
          'border'
        ),
        ...translateSearchKeyword(
          'settings.appearance.roundedWorkspaceCorners.keywords.divider',
          'divider'
        ),
        ...translateSearchKeyword(
          'settings.appearance.roundedWorkspaceCorners.keywords.corner',
          'corner'
        ),
        ...translateSearchKeyword(
          'settings.appearance.roundedWorkspaceCorners.keywords.pane',
          'pane'
        )
      ]
    }
  ]
)
