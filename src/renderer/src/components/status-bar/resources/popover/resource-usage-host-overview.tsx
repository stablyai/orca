import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { AppSection } from './resource-usage-metrics'
import { ResourceAppLeakHint } from './resource-usage-app-leak-hint'
import { ResourceHostPickerRow } from './resource-usage-host-picker-row'
import { ResourceFleetUsage } from '../fleet/ResourceFleetUsage'
import { fleetWorkerHosts } from '../fleet/resource-fleet-picks'
import { coordinatorLabel, localHostLabel } from '../fleet/resource-host-options'
import type { useResourcePickedHost } from '../use-resource-picked-host'

type PickerProps = React.ComponentProps<typeof ResourceHostPickerRow>

/** This app's memory, the host picker, and the picked fleet's usage above the host's rows. */
export function ResourceUsageHostOverview({
  app,
  appCollapsed,
  onToggleApp,
  localAgentMemory,
  groups,
  fleets,
  picks,
  picked
}: {
  app: React.ComponentProps<typeof AppSection>['app'] | null
  appCollapsed: boolean
  onToggleApp: () => void
  localAgentMemory: number
  groups: PickerProps['groups']
  fleets: PickerProps['fleets']
  picks: PickerProps['picks']
  picked: ReturnType<typeof useResourcePickedHost>
}): React.JSX.Element {
  const t = useTranslate()
  const { pick, fleet } = picked
  return (
    <>
      {app && (
        <div className="shrink-0 border-b border-border p-1">
          <AppSection app={app} isCollapsed={appCollapsed} onToggle={onToggleApp} />
          <ResourceAppLeakHint appMemory={app.memory} localAgentMemory={localAgentMemory} />
        </div>
      )}
      <div className="shrink-0 px-1 pt-1">
        <ResourceHostPickerRow
          groups={groups}
          fleets={fleets}
          picks={picks}
          pick={pick}
          selectedHostId={picked.selectedHostId}
          onChoose={picked.chooseHost}
        />
      </div>
      {fleet ? (
        <ResourceFleetUsage
          coordinatorLabel={coordinatorLabel(fleet, localHostLabel(t))}
          workers={fleetWorkerHosts(picks, fleet)}
          pick={pick}
        />
      ) : null}
    </>
  )
}
