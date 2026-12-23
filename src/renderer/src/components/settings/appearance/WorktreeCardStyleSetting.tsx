import type React from 'react'
import { useId, useState } from 'react'

import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import type { SettingsSearchEntry } from '../search/settings-search'
import { WORKTREE_CARD_STYLE_SETTING_ID } from './appearance-worktree-card-style-search'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { useTranslate } from '@/i18n/use-translate'
import { WorktreeCardStyleSample } from '@/components/sidebar/workspace-card/template/WorktreeCardStyleSample'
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
  const t = useTranslate()
  const labels = useWorktreeCardStyleLabels()
  const previewId = useId()
  const [previewOpen, setPreviewOpen] = useState(false)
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
        // Keeps the button and the styles together when a narrow row wraps.
        className="[&>:first-child]:basis-52"
        control={
          <div className="flex max-w-full items-center gap-2">
            <Button
              variant="outline"
              size="toolbar"
              aria-expanded={previewOpen}
              aria-controls={previewId}
              className="aria-expanded:bg-accent dark:aria-expanded:bg-accent"
              onClick={() => setPreviewOpen((open) => !open)}
            >
              {t('settings.appearance.worktreeCardStyle.preview', 'Preview')}
            </Button>
            <SettingsSegmentedControl<WorktreeCardStyle>
              size="sm"
              value={savedCardStyle}
              onChange={(style) => saveWorktreeCardStyle(style, 'settings', updateSettings)}
              ariaLabel={entry.title}
              options={WORKTREE_CARD_STYLES.map((style) => ({
                value: style,
                label: labels[style]
              }))}
            />
          </div>
        }
      />
      <Collapse id={previewId} open={previewOpen}>
        <div className="mb-3 rounded-lg border border-border bg-worktree-sidebar p-3">
          <div className="mx-auto w-70 max-w-full">
            <WorktreeCardStyleSample style={savedCardStyle} settings={settings} />
          </div>
        </div>
      </Collapse>
    </SearchableSetting>
  )
}
