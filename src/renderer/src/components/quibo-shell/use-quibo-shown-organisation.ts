import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type {
  QuiboMachineHealth,
  QuiboOrgSnapshot,
  QuiboOrgSummary
} from '../../../../shared/quibo/control-room-types'
import { dropOrgItems, liveReadings } from './quibo-computer-readings'
import type { QuiboFleetView } from './quibo-fleet-view'
import type {
  QuiboComputerConnection,
  QuiboComputerOption,
  QuiboMachineOverview
} from './quibo-shell-types'
import { formatComputerName } from './QuiboTopBar'
import { withWaitingAgents } from './quibo-waiting-agents'
import {
  collectQuiboWorkItems,
  mergeFleetSnapshot,
  withFleetNeedsYouCounts,
  type QuiboLoadedSnapshot
} from './quibo-work-items'

/** An organisation of a computer that went away before it was read. */
const unreadSnapshot = (org: QuiboOrgSummary): QuiboOrgSnapshot => ({
  org: dropOrgItems(org),
  online: false,
  error: null,
  actorKind: null,
  notionConnected: false,
  notionDataSourceName: null,
  tickets: [],
  approvals: [],
  claims: [],
  machines: [],
  projects: [],
  syncedAt: ''
})

/** The organisations and the selected one's work, from the selected computer or from every one. */
export function useQuiboShownOrganisation({
  allMachines,
  fleet,
  fleetView,
  physicalComputers,
  activeComputer,
  connection,
  health,
  ownOrgs,
  loaded,
  selectedOrgName
}: {
  allMachines: boolean
  fleet: readonly QuiboMachineOverview[]
  fleetView: QuiboFleetView
  physicalComputers: readonly QuiboComputerOption[]
  activeComputer: QuiboComputerOption
  connection: QuiboComputerConnection
  health: QuiboMachineHealth | null
  /** The selected computer's; All Machines reads the fleet's instead. */
  ownOrgs: QuiboOrgSummary[]
  loaded: QuiboLoadedSnapshot | null
  selectedOrgName: string | null
}) {
  const t = useTranslate()
  const fleetInput = useMemo(
    () => ({
      allMachines: true,
      orgName: fleetView.orgName,
      fleet,
      loaded: null,
      physicalComputers
    }),
    [fleetView.orgName, fleet, physicalComputers]
  )
  const live = useMemo(() => {
    const source = allMachines ? fleetView.home?.computer : activeComputer
    const sourceConnection = allMachines ? (source?.connection ?? 'connected') : connection
    const readings = liveReadings(sourceConnection, {
      health,
      orgs: allMachines ? [] : ownOrgs,
      snapshot: allMachines ? fleetView.snapshot : (loaded?.snapshot ?? null)
    })
    const summary = allMachines
      ? fleetView.orgs.find(({ name }) => name === fleetView.orgName)
      : ownOrgs.find(({ name }) => name === selectedOrgName)
    const known = readings.snapshot ?? (summary && unreadSnapshot(summary))
    if (sourceConnection === 'connected' || sourceConnection === 'connecting' || !known) {
      return readings
    }
    // Why: with its items gone, a dropped computer must not read as "nothing to do".
    const error = t('quibo.shell.couldNotReach', 'Could not reach {{computer}}', {
      computer: formatComputerName(source?.label ?? '')
    })
    return { ...readings, snapshot: { ...known, error } }
  }, [
    allMachines,
    fleetView,
    activeComputer,
    connection,
    health,
    ownOrgs,
    loaded,
    selectedOrgName,
    t
  ])

  const workItems = useMemo(
    () =>
      collectQuiboWorkItems(
        allMachines
          ? fleetInput
          : {
              allMachines,
              fleet,
              loaded: loaded && live.snapshot ? { ...loaded, snapshot: live.snapshot } : null,
              physicalComputers
            }
      ),
    [allMachines, fleetInput, fleet, loaded, live.snapshot, physicalComputers]
  )
  const snapshot = useMemo(
    () =>
      allMachines && live.snapshot
        ? mergeFleetSnapshot(live.snapshot, workItems, fleetInput)
        : live.snapshot,
    [allMachines, live.snapshot, workItems, fleetInput]
  )

  const orgs = useMemo<QuiboOrgSummary[]>(() => {
    if (!allMachines) {
      return withWaitingAgents(live.orgs, [live.snapshot])
    }
    const merged = snapshot?.online ? snapshot.org : null
    return withFleetNeedsYouCounts(
      fleetView.orgs.map((org) =>
        merged?.name === org.name
          ? {
              ...org,
              openTasksCount: merged.openTasksCount,
              runningAgentsCount: merged.runningAgentsCount,
              waitingAgentsCount: merged.waitingAgentsCount
            }
          : org
      ),
      fleetInput
    )
  }, [allMachines, live.orgs, live.snapshot, snapshot, fleetView.orgs, fleetInput])

  const activeOrg = useMemo(
    () =>
      orgs.find((o) => o.name === (allMachines ? fleetView.orgName : selectedOrgName)) ??
      (allMachines ? null : (orgs[0] ?? null)),
    [allMachines, orgs, fleetView.orgName, selectedOrgName]
  )

  return { live, snapshot, workItems, orgs, activeOrg }
}
