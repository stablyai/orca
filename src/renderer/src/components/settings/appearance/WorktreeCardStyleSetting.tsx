import type React from 'react'

import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import type { SettingsSearchEntry } from '../search/settings-search'
import { WORKTREE_CARD_STYLE_SETTING_ID } from './appearance-worktree-card-style-search'
import { saveWorktreeCardStyle } from '@/components/sidebar/workspace-card/template/save-worktree-card-style'
import { useWorktreeCardStyleLabels } from '@/components/sidebar/workspace-card/template/use-worktree-card-style-labels'
import {
  WORKTREE_CARD_STYLES,
  selectSavedWorktreeCardStyle,
  type WorktreeCardStyle
} from '@/store/appearance/worktree-card-style'

type WorktreeCardStyleSettingProps = {
  entry: SettingsSearchEntry
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  forceVisible?: boolean
}

export function WorktreeCardStyleSetting({
  entry,
  settings,
  updateSettings,
  forceVisible
}: WorktreeCardStyleSettingProps): React.JSX.Element {
  const labels = useWorktreeCardStyleLabels()
  const savedCardStyle = selectSavedWorktreeCardStyle(settings)
  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      id={WORKTREE_CARD_STYLE_SETTING_ID}
      forceVisible={forceVisible}
    >
      <SettingsRow
        label={entry.title}
        description={entry.description}
        control={
          <SettingsSegmentedControl<WorktreeCardStyle>
            size="sm"
            value={savedCardStyle}
            onChange={(style) => saveWorktreeCardStyle(style, 'settings', updateSettings)}
            ariaLabel={entry.title}
            options={WORKTREE_CARD_STYLES.map((style) => ({ value: style, label: labels[style] }))}
          />
        }
      />
    </SearchableSetting>
  )
}
