import { useId, useState } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { appStoreActions } from '@/store/actions'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Label } from '../../ui/label'
import { Textarea } from '../../ui/textarea'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroupSubsection } from '../section-layout/SettingsGroup'
import {
  getFileExplorerExclusionsEntry,
  getFollowSymlinkedDirectoriesEntry,
  getLayoutEntries
} from './appearance-search'

export function AppearanceFileExplorerSettings({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const layoutEntries = getLayoutEntries(t)
  const followSymlinkEntry = getFollowSymlinkedDirectoriesEntry(t)

  return (
    <SettingsGroupSubsection
      title={t('auto.components.settings.AppearancePane.8e374ce9a3', 'File explorer')}
    >
      <SearchableSetting
        title={
          layoutEntries[0]?.title ??
          t('auto.components.settings.AppearancePane.7e958ee950', 'Show Git-ignored files')
        }
        description={layoutEntries[0]?.description}
        keywords={layoutEntries[0]?.keywords}
      >
        <SettingsSwitchRow
          label={t('auto.components.settings.AppearancePane.7e958ee950', 'Show Git-ignored files')}
          description={t(
            'auto.components.settings.AppearancePane.gitIgnoredGlossary',
            'Files matched by .gitignore.'
          )}
          checked={settings.showGitIgnoredFiles ?? true}
          onChange={() =>
            updateSettings({
              showGitIgnoredFiles: !(settings.showGitIgnoredFiles ?? true)
            })
          }
        />
      </SearchableSetting>
      <SearchableSetting {...followSymlinkEntry}>
        <SettingsSwitchRow
          label={followSymlinkEntry.title}
          description={followSymlinkEntry.description}
          checked={settings.followSymlinkedDirectories ?? false}
          onChange={() =>
            updateSettings({
              followSymlinkedDirectories: !settings.followSymlinkedDirectories
            })
          }
        />
      </SearchableSetting>
      <FileExplorerExclusionsSetting patterns={settings.fileExplorerExcludePatterns ?? ''} />
    </SettingsGroupSubsection>
  )
}

function FileExplorerExclusionsSetting({ patterns }: { patterns: string }): React.JSX.Element {
  const t = useTranslate()
  const entry = getFileExplorerExclusionsEntry(t)
  const fieldId = useId()
  // A partially typed glob like * should not hide the entire tree while editing.
  const [draft, setDraft] = useState<string | null>(null)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'error'>('idle')
  const saving = saveState === 'saving'
  const save = async (): Promise<void> => {
    if (draft === null || saving) {
      return
    }
    setSaveState('saving')
    try {
      await appStoreActions.updateSettingsOrThrow({ fileExplorerExcludePatterns: draft.trim() })
      setDraft(null)
      setSaveState('idle')
    } catch {
      setSaveState('error')
    }
  }
  return (
    <SearchableSetting {...entry}>
      {draft === null ? (
        <SettingsRow
          label={entry.title}
          description={entry.description}
          control={
            <Button variant="outline" size="sm" onClick={() => setDraft(patterns)}>
              {t('settings.fileExplorerExclusions.edit', 'Edit patterns')}
            </Button>
          }
        />
      ) : (
        <div data-settings-row="" className="space-y-2 py-3">
          <div className="space-y-1">
            <Label htmlFor={fieldId}>{entry.title}</Label>
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.fileExplorerExclusions.hint',
                'One glob per line. Names like *.log match anywhere. Paths like src/**/*.log start at the workspace root. Clear all lines to remove this filter.'
              )}
            </p>
          </div>
          <Textarea
            id={fieldId}
            variant="code"
            rows={4}
            spellCheck={false}
            disabled={saving}
            maxLength={1000}
            value={draft}
            placeholder={t(
              'settings.fileExplorerExclusions.placeholder',
              '**/.DS_Store\n**/Thumbs.db\n**/node_modules'
            )}
            onChange={(event) => setDraft(event.target.value)}
          />
          {saveState === 'error' && (
            <p role="alert" className="text-xs text-destructive">
              {t(
                'settings.fileExplorerExclusions.saveFailed',
                'Could not save the patterns. Try again.'
              )}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => {
                setDraft(null)
                setSaveState('idle')
              }}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button size="sm" disabled={saving} onClick={() => void save()}>
              {saving
                ? t('settings.fileExplorerExclusions.saving', 'Saving…')
                : t('common.save', 'Save')}
            </Button>
          </div>
        </div>
      )}
    </SearchableSetting>
  )
}
