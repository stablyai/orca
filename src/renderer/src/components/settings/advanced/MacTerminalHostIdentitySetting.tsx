import { useState } from 'react'
import { RotateCw } from 'lucide-react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { DaemonActionDialog, useDaemonActions } from '../../shared/useDaemonActions'
import { Button } from '../../ui/button'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getExperimentalSearchEntry } from './experimental-search'

type Props = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

export function MacTerminalHostIdentitySetting({
  settings,
  updateSettings
}: Props): React.JSX.Element {
  const t = useTranslate()
  const entry = getExperimentalSearchEntry().macTerminalHostIdentity
  const enabled = settings.experimentalMacTerminalHostIdentity === true
  const [appliedValue, setAppliedValue] = useState(enabled)
  const daemonActions = useDaemonActions({
    onRestartSettled: (terminalsRestarted) => {
      if (terminalsRestarted) {
        setAppliedValue(enabled)
      }
    }
  })

  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      className="space-y-3 py-3"
      id="experimental-mac-terminal-host-identity"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 shrink space-y-0.5">
          <Label>{entry.title}</Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.experimental.macTerminalHostIdentity.copy',
              'Without this, terminals on this Mac can lose your local network (“No route to host”) after Orca updates or its terminal service crashes. Turning it on or off applies after you restart the terminal service. That ends running sessions; quitting Orca isn’t enough.'
            )}
          </p>
        </div>
        <Switch
          aria-label={entry.title}
          checked={enabled}
          disabled={daemonActions.isBusy}
          onCheckedChange={(checked) =>
            void updateSettings({ experimentalMacTerminalHostIdentity: checked })
          }
        />
      </div>
      {enabled !== appliedValue ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2">
          <p className="text-xs text-status-warning-text">
            {t(
              'settings.experimental.macTerminalHostIdentity.restartBanner',
              'Restart the terminal service to apply the change. This ends running sessions.'
            )}
          </p>
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            disabled={daemonActions.isBusy}
            onClick={() => daemonActions.setPending('restart')}
          >
            <RotateCw className="size-3" />
            {t('settings.experimental.macTerminalHostIdentity.restart', 'Restart terminals')}
          </Button>
        </div>
      ) : null}
      <DaemonActionDialog api={daemonActions} />
    </SearchableSetting>
  )
}
