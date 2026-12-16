import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { SearchableSetting } from '../settings/section-layout/SearchableSetting'
import { getExperimentalSearchEntry } from '../settings/advanced/experimental-search'

export function AppRailExperimentalSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const enabled = settings.experimentalAppRail === true
  const title = t('auto.components.settings.ExperimentalPane.appRail.title', 'App rail')
  return (
    <SearchableSetting
      title={title}
      description={t(
        'auto.components.settings.ExperimentalPane.appRail.description',
        'Icon bar on the left edge for switching between workspaces and other pages.'
      )}
      keywords={getExperimentalSearchEntry().appRail.keywords}
      className="space-y-3 py-3"
      id="experimental-app-rail"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 shrink space-y-0.5">
          <Label>{title}</Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.ExperimentalPane.appRail.copy',
              'Adds an icon bar to the left of the workspace list. Workspaces, Settings, and Help move onto it, and it stays visible when the list is collapsed.'
            )}
          </p>
        </div>
        <Switch
          checked={enabled}
          aria-label={t(
            'auto.components.settings.ExperimentalPane.appRail.toggleLabel',
            'Toggle app rail'
          )}
          onCheckedChange={() =>
            void updateSettings(
              enabled
                ? { experimentalAppRail: false, experimentalActivityCenter: false }
                : { experimentalAppRail: true }
            )
          }
        />
      </div>
      {enabled ? (
        <div className="flex items-start justify-between gap-4 border-l-2 border-border pl-4">
          <div className="min-w-0 shrink space-y-0.5">
            <Label>
              {t(
                'auto.components.settings.ExperimentalPane.appRail.compactTitle',
                'Compact floating rail'
              )}
            </Label>
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.settings.ExperimentalPane.appRail.compactCopy',
                'When the rail auto-hides, it hugs its icons as a small floating pill centered on the left edge instead of a full-height column, and opens from a wider passive edge zone.'
              )}
            </p>
          </div>
          <Switch
            checked={settings.appRailCompactAutoHide === true}
            aria-label={t(
              'auto.components.settings.ExperimentalPane.appRail.compactToggleLabel',
              'Toggle compact floating rail'
            )}
            onCheckedChange={() =>
              void updateSettings({
                appRailCompactAutoHide: settings.appRailCompactAutoHide !== true
              })
            }
          />
        </div>
      ) : null}
    </SearchableSetting>
  )
}
