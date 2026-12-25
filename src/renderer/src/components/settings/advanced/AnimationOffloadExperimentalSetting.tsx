import { useEffect, useState } from 'react'
import { RotateCw } from 'lucide-react'
import type { AnimationOffloadStatus } from '../../../../../shared/app-lifecycle/animation-offload-contract'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { matchesSettingsSearch } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getExperimentalSearchEntry } from './experimental-search'

type Props = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

export function AnimationOffloadExperimentalSetting({
  settings,
  updateSettings
}: Props): React.JSX.Element | null {
  const t = useTranslate()
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const enabled = settings.experimentalAnimationOffload === true
  const [status, setStatus] = useState<AnimationOffloadStatus | null>(null)
  const [relaunching, setRelaunching] = useState(false)

  useEffect(() => {
    let current = true
    void window.api?.app
      ?.getAnimationOffloadStatus?.()
      .then((next) => {
        if (current) {
          setStatus(next)
        }
      })
      .catch(() => {})
    return () => {
      current = false
    }
    // Turning it on again clears a pause, so the status depends on the setting.
  }, [enabled])

  const entry = getExperimentalSearchEntry().animationOffload
  if (!status || status.state === 'unsupported' || !matchesSettingsSearch(searchQuery, [entry])) {
    return null
  }

  const active = status.state === 'active'
  const activeNextLaunch = enabled && !status.killSwitched && !status.pausedAfterCrash

  const handleRelaunch = async (): Promise<void> => {
    setRelaunching(true)
    try {
      await window.api.app.relaunch()
    } catch {
      setRelaunching(false)
    }
  }

  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      className="space-y-3 py-3"
      id="experimental-animation-offload"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 shrink space-y-1">
          <Label>{entry.title}</Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.experimental.animationOffload.copy',
              'Spinners and pulses keep moving without waking the whole window for each frame. This uses less CPU and battery while agents work. Restart to apply.'
            )}
          </p>
          {enabled && status.killSwitched ? (
            <p className="text-xs text-status-warning-text">
              {t(
                'settings.experimental.animationOffload.killSwitched',
                'Paused by Orca for all users because of a known problem.'
              )}
            </p>
          ) : enabled && status.pausedAfterCrash ? (
            <p className="text-xs text-status-warning-text">
              {t(
                'settings.experimental.animationOffload.paused',
                'Paused for this version after graphics crashes. Turn it off and on again to retry.'
              )}
            </p>
          ) : active ? (
            <p className="text-xs text-status-success">
              {t('settings.experimental.animationOffload.active', 'Active in this session.')}
            </p>
          ) : null}
        </div>
        <Switch
          aria-label={entry.title}
          checked={enabled}
          disabled={relaunching}
          onCheckedChange={(checked) =>
            void updateSettings({ experimentalAnimationOffload: checked })
          }
        />
      </div>
      {activeNextLaunch !== active ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2">
          <p className="text-xs text-status-warning-text">
            {t(
              'settings.experimental.animationOffload.restartBanner',
              'Restart Orca to apply the change.'
            )}
          </p>
          <Button
            size="sm"
            className="shrink-0"
            disabled={relaunching}
            onClick={() => void handleRelaunch()}
          >
            <RotateCw className="size-3" />
            {t('settings.experimental.animationOffload.restartNow', 'Restart now')}
          </Button>
        </div>
      ) : null}
    </SearchableSetting>
  )
}
