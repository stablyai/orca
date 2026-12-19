import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '../ui/label'
import { SearchableSetting } from '../settings/section-layout/SearchableSetting'
import { Switch } from '@/components/ui/switch'
import {
  getFleetExperimentalSearchEntry,
  getWorkerFleetExperimentalSearchEntry
} from './fleet-experimental-search'

export function FleetExperimentalSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getFleetExperimentalSearchEntry()
  const enabled = settings.experimentalFleetDashboard === true
  return (
    <>
      <WorkerFleetSetting settings={settings} updateSettings={updateSettings} />
      <SearchableSetting
        title={entry.title}
        description={entry.description}
        keywords={entry.keywords}
        className="flex items-start justify-between gap-4 py-3"
        id="fleet-dashboard"
      >
        <div className="min-w-0 shrink space-y-0.5">
          <Label>{entry.title}</Label>
          <p className="text-xs text-muted-foreground">{entry.description}</p>
        </div>
        <Switch
          checked={enabled}
          aria-label={t('fleet.settings.toggleLabel', 'Toggle the Fleet page')}
          onCheckedChange={() => updateSettings({ experimentalFleetDashboard: !enabled })}
        />
      </SearchableSetting>
    </>
  )
}

/** The worker fleet's own switch: leases, wake holds, moves, placement and logins for paired hosts. */
function WorkerFleetSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getWorkerFleetExperimentalSearchEntry()
  const enabled = settings.experimentalWorkerFleet === true
  return (
    <>
      <SearchableSetting
        title={entry.title}
        description={entry.description}
        keywords={entry.keywords}
        className="flex items-start justify-between gap-4 py-3"
        id="worker-fleet"
      >
        <div className="min-w-0 shrink space-y-0.5">
          <Label>{entry.title}</Label>
          <p className="text-xs text-muted-foreground">{entry.description}</p>
        </div>
        <Switch
          checked={enabled}
          aria-label={t('fleet.settings.workerFleetToggleLabel', 'Toggle the worker fleet')}
          onCheckedChange={() => updateSettings({ experimentalWorkerFleet: !enabled })}
        />
      </SearchableSetting>
      {enabled ? (
        <ComputerUseOfferSetting settings={settings} updateSettings={updateSettings} />
      ) : null}
    </>
  )
}

/** On a worker host: lets work its coordinator places here use computer use (drive this desktop). */
function ComputerUseOfferSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const offered = settings.fleetOfferComputerUse === true
  const title = t('fleet.settings.computerUseTitle', 'Offer computer use to my coordinator')
  return (
    <div className="flex items-start justify-between gap-4 py-3 pl-4">
      <div className="min-w-0 shrink space-y-0.5">
        <Label>{title}</Label>
        <p className="text-xs text-muted-foreground">
          {t(
            'fleet.settings.computerUseDescription',
            'When this Orca is a fleet worker, agents its coordinator starts here may drive this desktop (macOS: Accessibility and Screen Recording granted, session unlocked). Work that needs computer use is placed only on hosts that offer it.'
          )}
        </p>
      </div>
      <Switch
        checked={offered}
        aria-label={title}
        onCheckedChange={() => updateSettings({ fleetOfferComputerUse: !offered })}
      />
    </div>
  )
}
