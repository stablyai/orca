import { useState } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { SearchableSetting } from '../../settings/section-layout/SearchableSetting'
import { getExperimentalSearchEntry } from '../../settings/advanced/experimental-search'
import { OwnerMessageRetentionSetting } from './OwnerMessageRetentionSetting'

export function ActivityCenterExperimentalSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const [confirmAppRailOpen, setConfirmAppRailOpen] = useState(false)
  const appRailEnabled = settings.experimentalAppRail === true
  const enabled = appRailEnabled && settings.experimentalActivityCenter === true
  const title = t(
    'auto.components.settings.ExperimentalPane.activityCenter.title',
    'Activity Center'
  )

  return (
    <>
      <SearchableSetting
        title={title}
        description={t(
          'auto.components.settings.ExperimentalPane.activityCenter.description',
          'Unified inbox on the app rail for agents and bots that need your attention.'
        )}
        keywords={getExperimentalSearchEntry().activityCenter.keywords}
        className="space-y-3 py-3"
        id="experimental-activity-center"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 shrink space-y-0.5">
            <Label>{title}</Label>
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.settings.ExperimentalPane.activityCenter.copy',
                'Adds an Activity inbox to the app rail for agents waiting on you, unread completions, and bot requests. Requires App rail.'
              )}
            </p>
          </div>
          <Switch
            checked={enabled}
            aria-label={t(
              'auto.components.settings.ExperimentalPane.activityCenter.toggleLabel',
              'Toggle Activity Center'
            )}
            onCheckedChange={(checked) => {
              if (!checked) {
                void updateSettings({ experimentalActivityCenter: false })
                return
              }
              if (appRailEnabled) {
                void updateSettings({ experimentalActivityCenter: true })
                return
              }
              setConfirmAppRailOpen(true)
            }}
          />
        </div>
        {enabled ? (
          <OwnerMessageRetentionSetting settings={settings} updateSettings={updateSettings} />
        ) : null}
      </SearchableSetting>

      <Dialog open={confirmAppRailOpen} onOpenChange={setConfirmAppRailOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t(
                'auto.components.settings.ExperimentalPane.activityCenter.confirmAppRailTitle',
                'Turn on App rail for Activity Center?'
              )}
            </DialogTitle>
            <DialogDescription>
              {t(
                'auto.components.settings.ExperimentalPane.activityCenter.confirmAppRailDescription',
                'Activity Center lives on the app rail. Turning it on will also turn on the App rail experimental feature.'
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmAppRailOpen(false)}>
              {t(
                'auto.components.settings.ExperimentalPane.activityCenter.confirmAppRailCancel',
                'Cancel'
              )}
            </Button>
            <Button
              onClick={() => {
                setConfirmAppRailOpen(false)
                void updateSettings({
                  experimentalAppRail: true,
                  experimentalActivityCenter: true
                })
              }}
            >
              {t(
                'auto.components.settings.ExperimentalPane.activityCenter.confirmAppRailConfirm',
                'Turn on both'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
