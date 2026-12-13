import { useEffect, useState } from 'react'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { SearchableSetting } from '../settings/section-layout/SearchableSetting'
import { SettingsSegmentedControl } from '../settings/form-controls/SettingsFormControls'
import { getExperimentalSearchEntry } from '../settings/advanced/experimental-search'

export function BotDockExperimentalSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getExperimentalSearchEntry().botDock
  const enabled = settings.experimentalBotDock === true
  const [supported, setSupported] = useState(true)
  useEffect(() => {
    let live = true
    void window.api.botDock?.supported?.().then((next) => {
      if (live) {
        setSupported(next)
      }
    })
    return () => {
      live = false
    }
  }, [])
  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      className="space-y-3 py-3"
      id="experimental-bot-dock"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 shrink space-y-0.5">
          <Label>{entry.title}</Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'components.botDock.setting.copy',
              'Keeps your bots at the edge of the screen, above other apps, with the state the Bots sidebar shows. Hover it to see their names; click a bot to open it in Orca. It never takes the keyboard from the app you are in.'
            )}
          </p>
          {supported ? null : (
            <p className="text-xs text-muted-foreground">
              {t(
                'components.botDock.setting.unsupported',
                'Not available on Wayland, where apps can’t keep a window at a screen edge.'
              )}
            </p>
          )}
        </div>
        <Switch
          checked={enabled && supported}
          disabled={!supported}
          aria-label={entry.title}
          onCheckedChange={(checked) => updateSettings({ experimentalBotDock: checked })}
        />
      </div>
      {enabled && supported ? (
        <div className="ml-4 flex items-start justify-between gap-4 border-l border-border pl-4">
          <Label>{t('components.botDock.setting.side', 'Screen edge')}</Label>
          <SettingsSegmentedControl
            value={settings.botDockSide === 'left' ? 'left' : 'right'}
            onChange={(next) => updateSettings({ botDockSide: next })}
            ariaLabel={t('components.botDock.setting.side', 'Screen edge')}
            size="sm"
            options={[
              { value: 'left', label: t('components.botDock.setting.left', 'Left') },
              { value: 'right', label: t('components.botDock.setting.right', 'Right') }
            ]}
          />
        </div>
      ) : null}
    </SearchableSetting>
  )
}
