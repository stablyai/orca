import { useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '../../ui/button'
import { Switch } from '../../ui/switch'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { openCurrentReleaseNotes } from '../../release-notes/use-release-notes-on-launch'
import { getReleaseNotesSettingCopy } from './release-notes-setting-copy'
import { getReleaseNotesSearchEntry } from './updates-search'

export function ReleaseNotesSetting(): React.JSX.Element {
  const t = useTranslate()
  const showOnUpdate = useAppStoreKey(
    'settings',
    (settings) => settings?.releaseNotesShowOnUpdate !== false
  )
  const [opening, setOpening] = useState(false)
  const { title, description } = getReleaseNotesSettingCopy(t)

  const openNotes = (): void => {
    setOpening(true)
    void openCurrentReleaseNotes()
      .then((opened) => {
        if (!opened) {
          toast.error(
            t(
              'settings.releaseNotes.unavailable',
              "Couldn't load the release notes. Try again later."
            )
          )
        }
      })
      .catch(() => {
        toast.error(
          t(
            'settings.releaseNotes.unavailable',
            "Couldn't load the release notes. Try again later."
          )
        )
      })
      .finally(() => setOpening(false))
  }

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getReleaseNotesSearchEntry().keywords}
    >
      <SettingsRow
        label={title}
        description={description}
        control={
          <div className="flex items-center gap-3">
            <Button variant="outline" size="sm" disabled={opening} onClick={openNotes}>
              {t('settings.releaseNotes.open', "See what's new")}
            </Button>
            <Switch
              checked={showOnUpdate}
              aria-label={title}
              onCheckedChange={(checked) => {
                void appStoreActions
                  .updateSettings({ releaseNotesShowOnUpdate: checked })
                  .catch(console.error)
              }}
            />
          </div>
        }
      />
    </SearchableSetting>
  )
}
