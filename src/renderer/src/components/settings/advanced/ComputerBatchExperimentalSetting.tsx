import { useEffect, useState } from 'react'
import type { ComputerBatchApprovedApp } from '#shared/computer/computer-batch-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { Button } from '../../ui/button'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { matchesSettingsSearch } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getExperimentalSearchEntry } from './experimental-search'
import { useTranslate } from '@/i18n/use-translate'

type Props = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

export function ComputerBatchExperimentalSetting({
  settings,
  updateSettings
}: Props): React.JSX.Element | null {
  const t = useTranslate()
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const entry = getExperimentalSearchEntry().computerBatch
  // Why not in the web client: the switch would only change the browser's copy, and the host decides.
  const visible = !isWebClientLocation() && matchesSettingsSearch(searchQuery, [entry])
  const enabled = settings.experimentalComputerBatch === true
  const [approvedApps, setApprovedApps] = useState<ComputerBatchApprovedApp[]>([])
  useEffect(() => {
    if (!visible) {
      return
    }
    let current = true
    // Why not a setting: anything that can write settings could then approve an app.
    void window.api.computerUsePermissions
      .listBatchApprovedApps()
      .then((apps) => current && setApprovedApps(apps))
      .catch(() => {})
    return () => {
      current = false
    }
  }, [visible, enabled])
  if (!visible) {
    return null
  }
  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      className="space-y-3 py-3"
      id="experimental-computer-batch"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 shrink space-y-0.5">
          <Label>{entry.title}</Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.experimental.computerBatch.copyWithOverlay',
              'Agents send several computer-use steps in one request, through `orca computer run` or the `orca computer mcp` server. Steps run faster than you can follow. A bar at the bottom of the screen shows what the agent is doing and has a Stop button; pressing Esc twice also stops it, and so does `orca computer cancel`. Orca asks you before an agent controls an app for the first time. This is new and not yet proven on real apps, so stay at the computer and do not leave it running unattended. macOS only. Experimental.'
            )}
          </p>
        </div>
        <Switch
          checked={enabled}
          aria-label={t(
            'settings.experimental.computerBatch.toggleLabel',
            'Toggle fast computer use'
          )}
          onCheckedChange={() => updateSettings({ experimentalComputerBatch: !enabled })}
        />
      </div>
      {approvedApps.length > 0 ? (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.experimental.computerBatch.approvedApps',
              'Apps you allowed agents to control this way:'
            )}
          </p>
          <ul className="space-y-1">
            {approvedApps.map((app) => (
              <li key={app.bundleId} className="flex items-center justify-between gap-4 text-xs">
                <span className="min-w-0 truncate">
                  {app.name} <span className="text-muted-foreground">{app.bundleId}</span>
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    void window.api.computerUsePermissions
                      .removeBatchApprovedApp(app.bundleId)
                      .then(setApprovedApps)
                      .catch(() => {})
                  }
                >
                  {t('settings.experimental.computerBatch.removeApp', 'Remove')}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </SearchableSetting>
  )
}
