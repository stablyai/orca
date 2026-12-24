import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { QUIBO_FACTORY_PLUGIN_KEY } from '@/components/factory-page/quibo-factory-view'
import { useTranslate } from '@/i18n/use-translate'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { dropOrgItems, dropSnapshotItems } from './quibo-computer-readings'
import { UNKNOWN_CLAUDE_LIMITS } from './quibo-claude-limits'
import { LOCAL_ID, pickDefaultOrg, readFleetView, startComputerId } from './quibo-fleet-view'
import { hasConfirmedNoOrganisation } from './quibo-no-organisation'
import { getQuiboOrgSnapshotRpc, listQuiboOrgsRpc } from './quibo-runtime-client'
import { ALL_MACHINES_ID, type QuiboComputerOption, type QuiboSectionId } from './quibo-shell-types'
import { formatComputerName } from './QuiboTopBar'
import { buildAllMachinesOption, useQuiboFleet } from './use-quibo-fleet'
import { useQuiboPhysicalComputers } from './use-quibo-physical-computers'
import { useQuiboItemRefresh } from './use-quibo-item-refresh'
import { useQuiboLiveChanges } from './use-quibo-live-changes'
import { useQuiboMachineDetails } from './use-quibo-machine-details'
import { useQuiboShellActions } from './use-quibo-shell-actions'
import { useQuiboShownOrganisation } from './use-quibo-shown-organisation'
import type { QuiboLoadedSnapshot } from './quibo-work-items'

const POLL_MS = 10_000

function targetComputerId(target: RuntimeClientTarget): string {
  return target.kind === 'environment' ? target.environmentId : LOCAL_ID
}

const computerTarget = (id: string): RuntimeClientTarget =>
  id === LOCAL_ID ? { kind: 'local' } : { kind: 'environment', environmentId: id }

export function useQuiboShellState() {
  const t = useTranslate()
  /** Null until the person picks a computer, so nothing that connects later overrides a pick. */
  const [pickedHostId, setPickedHostId] = useState<string | null>(null)
  const [selectedOrgName, setSelectedOrgName] = useState<string | null>(null)
  const [section, setSection] = useState<QuiboSectionId>('home')
  const [ownOrgs, setOrgs] = useState<QuiboOrgSummary[]>([])
  const [orgsLoading, setOrgsLoading] = useState(true)
  const [orgsFailed, setOrgsFailed] = useState(false)
  const [orgsAnsweredBy, setOrgsAnsweredBy] = useState<RuntimeClientTarget | null>(null)
  const [loaded, setLoaded] = useState<QuiboLoadedSnapshot | null>(null)
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null)

  const physicalComputers = useQuiboPhysicalComputers()
  const { fleet, refreshFleet, refreshFleetComputer, readFleetComputer } = useQuiboFleet(
    physicalComputers,
    selectedOrgName
  )
  const picked =
    pickedHostId === ALL_MACHINES_ID || physicalComputers.some(({ id }) => id === pickedHostId)
  const selectedHostId = picked && pickedHostId ? pickedHostId : startComputerId(fleet)
  const allMachines = selectedHostId === ALL_MACHINES_ID
  const fleetView = useMemo(() => readFleetView(fleet, selectedOrgName), [fleet, selectedOrgName])

  // Why: status polls rebuild the options; keying on id keeps refreshAll (and the snapshot) stable across them.
  const fleetTargetId = fleetView.home ? targetComputerId(fleetView.home.computer.target) : LOCAL_ID
  const targetId = allMachines ? fleetTargetId : selectedHostId
  const target = useMemo(() => computerTarget(targetId), [targetId])
  const computers = useMemo<QuiboComputerOption[]>(
    () => [
      buildAllMachinesOption(physicalComputers, computerTarget(fleetTargetId), t),
      ...physicalComputers
    ],
    [physicalComputers, fleetTargetId, t]
  )
  const activeComputer = useMemo(
    () => computers.find((c) => c.id === selectedHostId) ?? computers[0],
    [computers, selectedHostId]
  )
  const targetRef = useRef(target)
  useEffect(() => {
    targetRef.current = target
  }, [target])
  // Why: a slow reply for the previous organisation must not replace the one selected now.
  const selectedOrgRef = useRef(selectedOrgName)
  const chooseOrg = useCallback((orgName: string | null) => {
    selectedOrgRef.current = orgName
    setSelectedOrgName(orgName)
  }, [])
  useEffect(() => {
    if (allMachines && fleetView.orgName !== selectedOrgName) {
      chooseOrg(fleetView.orgName)
    }
  }, [allMachines, fleetView.orgName, selectedOrgName, chooseOrg])
  const { health, healthChecking, refreshMachineDetails, markHealthChecked, resetMachineDetails } =
    useQuiboMachineDetails(target)

  const refreshSelected = useCallback(async () => {
    // The fleet has its own reads of the organisations.
    if (allMachines) {
      refreshMachineDetails()
      return
    }
    // Why: a slow reply from the previous computer must not land on the one selected now.
    const isCurrent = (): boolean => targetRef.current === target
    try {
      const nextOrgs = await listQuiboOrgsRpc(target)
      if (!isCurrent()) {
        return
      }
      setOrgs(nextOrgs)
      setOrgsAnsweredBy(target)
      setOrgsFailed(false)
      setOrgsLoading(false)
      setLastSyncedAt(Date.now())

      // Why: not awaited, so a slow health check never holds back the orgs or the snapshot.
      refreshMachineDetails()

      // An organisation selected meanwhile has its own refresh.
      if (selectedOrgRef.current !== selectedOrgName) {
        return
      }
      const chosenOrg = pickDefaultOrg(nextOrgs, selectedOrgName)
      if (chosenOrg !== selectedOrgName) {
        chooseOrg(chosenOrg)
      }
      if (chosenOrg) {
        const snap = await getQuiboOrgSnapshotRpc(target, chosenOrg).catch(() => null)
        if (snap && isCurrent() && selectedOrgRef.current === chosenOrg) {
          setLoaded({ snapshot: snap, computerId: targetComputerId(target) })
        }
      } else {
        setLoaded(null)
      }
    } catch {
      if (!isCurrent()) {
        return
      }
      setOrgsLoading(false)
      setOrgsFailed(true)
      // Why: an unreachable computer never gets a health request, so end its check here.
      markHealthChecked()
    }
  }, [allMachines, target, selectedOrgName, chooseOrg, refreshMachineDetails, markHealthChecked])
  const refreshAll = useCallback(async () => {
    await Promise.all([refreshSelected(), refreshFleet()])
  }, [refreshSelected, refreshFleet])

  useEffect(() => {
    setOrgsLoading(true)
    setLoaded(null)
    void refreshSelected()
    const uninstall = installWindowVisibilityInterval({
      run: () => void refreshSelected(),
      intervalMs: POLL_MS,
      slowWhileUnfocused: true
    })
    return () => uninstall()
  }, [refreshSelected])

  useEffect(
    () =>
      window.api?.plugins?.onSettingsChanged?.((change) => {
        if (change.pluginKey === QUIBO_FACTORY_PLUGIN_KEY) {
          void refreshAll()
        }
      }),
    [refreshAll]
  )

  // Why: forget a dropped computer's items, and on reconnect read them again without waiting for the poll.
  const connected = activeComputer.connection === 'connected'
  const lastConnectionRef = useRef({ target, connected })
  useEffect(() => {
    const last = lastConnectionRef.current
    lastConnectionRef.current = { target, connected }
    if (last.target === target && !last.connected && connected) {
      void refreshSelected()
    }
  }, [target, connected, refreshSelected])
  useEffect(() => {
    if (!connected) {
      setOrgs((prev) => prev.map(dropOrgItems))
      setLoaded((prev) => prev && { ...prev, snapshot: dropSnapshotItems(prev.snapshot) })
    }
  }, [connected])

  const selectComputer = useCallback(
    (hostId: string) => {
      setPickedHostId(hostId)
      chooseOrg(null)
      setLoaded(null)
      setOrgs([])
      setOrgsAnsweredBy(null)
      setOrgsFailed(false)
      resetMachineDetails()
    },
    [chooseOrg, resetMachineDetails]
  )

  const selectOrg = useCallback(
    (orgName: string) => {
      chooseOrg(orgName)
      if (allMachines) {
        return
      }
      setLoaded((prev) => (prev?.snapshot.org.name === orgName ? prev : null))
      void getQuiboOrgSnapshotRpc(target, orgName)
        .then((snap) => {
          if (targetRef.current === target && selectedOrgRef.current === orgName) {
            setLoaded({ snapshot: snap, computerId: targetComputerId(target) })
          }
        })
        .catch(() => {})
    },
    [allMachines, target, chooseOrg]
  )

  const refreshItem = useQuiboItemRefresh({
    fleet,
    loadedComputerId: loaded?.computerId ?? null,
    refreshFleetComputer,
    refreshLoaded: refreshSelected
  })
  useQuiboLiveChanges(fleet, fleetView.orgName, async (computerId) => {
    await Promise.all([
      readFleetComputer(computerId),
      computerId === targetId ? refreshSelected() : undefined
    ])
  })
  const { busyActionId, actionNotice, decideApproval, launchTicket, answerTicket, cancelTicket } =
    useQuiboShellActions(refreshItem)

  // Why: orgs failing to load proves the computer is unreachable before its status catches up.
  const connection =
    orgsFailed && !allMachines && activeComputer.connection === 'connected'
      ? 'offline'
      : activeComputer.connection
  const { live, snapshot, workItems, orgs, activeOrg } = useQuiboShownOrganisation({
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
  })
  const failed = allMachines ? fleetView.failed : orgsFailed
  const loading = allMachines ? fleetView.loading : orgsLoading
  const targetEntry = fleet.find(({ computer }) => computer.id === targetId)

  return {
    computers,
    activeComputer,
    target,
    selectComputer,
    orgs,
    orgsLoading: loading,
    orgsError: failed
      ? t(
          'quibo.shell.orgsError',
          'Could not reach the selected computer. Make sure Quibo is running there and try again.'
        )
      : null,
    noOrganisation: hasConfirmedNoOrganisation({
      connection,
      loading,
      failed,
      answered: allMachines || orgsAnsweredBy === target,
      orgCount: orgs.length,
      fleet: allMachines ? fleet : null
    }),
    activeOrg,
    selectOrg,
    section,
    setSection,
    snapshot,
    workItems,
    health: live.health,
    healthChecking: connection === 'connected' ? healthChecking : connection === 'connecting',
    fleet,
    claudeLimits: targetEntry?.claudeLimits ?? UNKNOWN_CLAUDE_LIMITS,
    /** Where the selected organisation is read and acted on; it differs from the selected one in All Machines. */
    targetComputerName: formatComputerName(
      targetEntry?.health?.hostname || (targetEntry?.computer ?? activeComputer).label
    ),
    busyActionId,
    actionNotice,
    lastSyncedAt: allMachines ? (targetEntry?.orgsReadAt ?? null) : lastSyncedAt,
    refreshAll,
    decideApproval,
    launchTicket,
    answerTicket,
    cancelTicket
  }
}

export type QuiboShellState = ReturnType<typeof useQuiboShellState>
