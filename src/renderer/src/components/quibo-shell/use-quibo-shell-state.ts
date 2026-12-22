import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  computerConnectionSignature,
  computerSubtitle,
  computerTransport,
  parseComputerConnectionSignature
} from './quibo-computer-connection'
import { dropOrgItems, dropSnapshotItems, liveReadings } from './quibo-computer-readings'
import { getQuiboOrgSnapshotRpc, listQuiboOrgsRpc } from './quibo-runtime-client'
import type { QuiboComputerOption, QuiboSectionId } from './quibo-shell-types'
import { buildAllMachinesOption, mergeFleetOrgs, useQuiboFleet } from './use-quibo-fleet'
import { useQuiboItemRefresh } from './use-quibo-item-refresh'
import { useQuiboMachineDetails } from './use-quibo-machine-details'
import { useQuiboShellActions } from './use-quibo-shell-actions'
import {
  collectQuiboWorkItems,
  countNeedsYou,
  withFleetNeedsYouCounts,
  type QuiboLoadedSnapshot
} from './quibo-work-items'

const POLL_MS = 10_000
const LOCAL_ID = 'local'

function pickDefaultOrg(orgs: readonly QuiboOrgSummary[], current: string | null): string | null {
  if (current && orgs.some((o) => o.name === current)) {
    return current
  }
  const lh = orgs.find((o) => o.name.toLowerCase().includes('learning heroes'))
  return lh?.name ?? orgs[0]?.name ?? null
}

function targetComputerId(target: RuntimeClientTarget): string {
  return target.kind === 'environment' ? target.environmentId : LOCAL_ID
}

export function useQuiboShellState() {
  const t = useTranslate()
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  // Why: select a primitive signature so unrelated host-status churn does not re-render the shell.
  const connectionSignature = useAppStoreKey(
    'runtimeStatusByEnvironmentId',
    computerConnectionSignature
  )
  const [selectedHostId, setSelectedHostId] = useState<string>(LOCAL_ID)
  const [selectedOrgName, setSelectedOrgName] = useState<string | null>(null)
  const [section, setSection] = useState<QuiboSectionId>('home')
  const [orgs, setOrgs] = useState<QuiboOrgSummary[]>([])
  const [orgsLoading, setOrgsLoading] = useState(true)
  const [orgsFailed, setOrgsFailed] = useState(false)
  const [loaded, setLoaded] = useState<QuiboLoadedSnapshot | null>(null)
  const snapshot = loaded?.snapshot ?? null
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null)
  const autoSwitchedRemoteRef = useRef(false)

  const physicalComputers = useMemo<QuiboComputerOption[]>(() => {
    const list: QuiboComputerOption[] = [
      {
        id: LOCAL_ID,
        label: t('quibo.shell.computers.thisComputer', 'This computer'),
        subtitle: t('quibo.shell.computers.local', 'Local'),
        target: { kind: 'local' },
        online: true,
        connection: 'connected',
        transport: 'local',
        isLocal: true,
        address: null
      }
    ]
    const connectionById = parseComputerConnectionSignature(connectionSignature)
    for (const env of runtimeEnvironments ?? []) {
      if (!env?.id) {
        continue
      }
      const { transport, address } = computerTransport(env)
      const connection = connectionById.get(env.id) ?? 'connecting'
      const online = connection === 'connected'
      list.push({
        id: env.id,
        label: env.name || env.id,
        subtitle: computerSubtitle(connection, transport),
        target: { kind: 'environment', environmentId: env.id },
        online,
        connection,
        transport,
        isLocal: false,
        address
      })
    }
    return list
  }, [runtimeEnvironments, connectionSignature, t])

  const computers = useMemo<QuiboComputerOption[]>(
    () => [buildAllMachinesOption(physicalComputers, t), ...physicalComputers],
    [physicalComputers, t]
  )

  const { fleet, refreshFleet, refreshFleetComputer } = useQuiboFleet(
    physicalComputers,
    selectedOrgName
  )

  const activeComputer = useMemo(
    () => computers.find((c) => c.id === selectedHostId) ?? computers[0],
    [computers, selectedHostId]
  )
  // Why: status polls rebuild `computers`; keying on id keeps refreshAll (and the snapshot) stable across them.
  const targetKind = activeComputer.target.kind
  const targetEnvId =
    activeComputer.target.kind === 'environment' ? activeComputer.target.environmentId : null
  const target = useMemo<RuntimeClientTarget>(
    () =>
      targetKind === 'environment' && targetEnvId
        ? { kind: 'environment', environmentId: targetEnvId }
        : { kind: 'local' },
    [targetKind, targetEnvId]
  )
  const targetRef = useRef(target)
  useEffect(() => {
    targetRef.current = target
  }, [target])
  const computersRef = useRef(computers)
  useEffect(() => {
    computersRef.current = computers
  }, [computers])
  const {
    health,
    healthChecking,
    automations,
    claudeLimits,
    refreshMachineDetails,
    markHealthChecked,
    resetMachineDetails
  } = useQuiboMachineDetails(target)

  const refreshAll = useCallback(async () => {
    // Why: a slow reply from the previous computer must not land on the one selected now.
    const isCurrent = (): boolean => targetRef.current === target
    try {
      const nextOrgs = await listQuiboOrgsRpc(target)
      if (!isCurrent()) {
        return
      }
      setOrgs(nextOrgs)
      setOrgsFailed(false)
      setOrgsLoading(false)
      setLastSyncedAt(Date.now())

      // If local Mac has no orgs configured but a paired remote host exists, auto-select it once.
      if (nextOrgs.length === 0 && selectedHostId === LOCAL_ID && !autoSwitchedRemoteRef.current) {
        const onlineRemote = computersRef.current.find((c) => !c.isLocal && c.online)
        if (onlineRemote) {
          autoSwitchedRemoteRef.current = true
          setSelectedHostId(onlineRemote.id)
          return
        }
      }

      // Why: not awaited, so a slow health check never holds back the orgs or the snapshot.
      refreshMachineDetails()

      const chosenOrg = pickDefaultOrg(nextOrgs, selectedOrgName)
      if (chosenOrg !== selectedOrgName) {
        setSelectedOrgName(chosenOrg)
      }
      if (chosenOrg) {
        const snap = await getQuiboOrgSnapshotRpc(target, chosenOrg).catch(() => null)
        if (snap && isCurrent()) {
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
  }, [target, selectedHostId, selectedOrgName, refreshMachineDetails, markHealthChecked])

  useEffect(() => {
    setOrgsLoading(true)
    setLoaded(null)
    void refreshAll()
    const uninstall = installWindowVisibilityInterval({
      run: () => void refreshAll(),
      intervalMs: POLL_MS,
      slowWhileUnfocused: true
    })
    return () => uninstall()
  }, [refreshAll])

  // Why: forget a dropped computer's items, and on reconnect read them again without waiting for the poll.
  const connected = activeComputer.connection === 'connected'
  const lastConnectionRef = useRef({ target, connected })
  useEffect(() => {
    const last = lastConnectionRef.current
    lastConnectionRef.current = { target, connected }
    if (last.target === target && !last.connected && connected) {
      void refreshAll()
    }
  }, [target, connected, refreshAll])
  useEffect(() => {
    if (!connected) {
      setOrgs((prev) => prev.map(dropOrgItems))
      setLoaded((prev) => prev && { ...prev, snapshot: dropSnapshotItems(prev.snapshot) })
    }
  }, [connected])

  const selectComputer = useCallback(
    (hostId: string) => {
      setSelectedHostId(hostId)
      setSelectedOrgName(null)
      setLoaded(null)
      setOrgs([])
      setOrgsFailed(false)
      resetMachineDetails()
    },
    [resetMachineDetails]
  )

  const selectOrg = useCallback(
    (orgName: string) => {
      setSelectedOrgName(orgName)
      void getQuiboOrgSnapshotRpc(target, orgName)
        .then((snap) => {
          if (targetRef.current === target) {
            setLoaded({ snapshot: snap, computerId: targetComputerId(target) })
          }
        })
        .catch(() => {})
    },
    [target]
  )

  const refreshItem = useQuiboItemRefresh({
    fleet,
    loadedComputerId: loaded?.computerId ?? null,
    refreshFleetComputer,
    refreshLoaded: refreshAll
  })
  const { busyActionId, actionNotice, decideApproval, launchTicket } =
    useQuiboShellActions(refreshItem)

  // Why: orgs failing to load proves the computer is unreachable before its status catches up.
  const connection =
    orgsFailed && activeComputer.connection === 'connected' ? 'offline' : activeComputer.connection
  const live = useMemo(() => {
    const readings = liveReadings(connection, { health, orgs, snapshot })
    if (connection === 'connected' || !readings.snapshot) {
      return readings
    }
    // Why: with its items gone, a dropped computer must not read as "nothing to do".
    const error = t('quibo.shell.couldNotReach', 'Could not reach {{computer}}', {
      computer: activeComputer.label
    })
    return { ...readings, snapshot: { ...readings.snapshot, error } }
  }, [connection, health, orgs, snapshot, activeComputer.label, t])

  const workItemsInput = useMemo(
    () => ({
      allMachines: Boolean(activeComputer.isAllMachines),
      fleet,
      loaded: loaded && live.snapshot ? { ...loaded, snapshot: live.snapshot } : null,
      physicalComputers
    }),
    [activeComputer.isAllMachines, fleet, loaded, live.snapshot, physicalComputers]
  )
  const workItems = useMemo(() => collectQuiboWorkItems(workItemsInput), [workItemsInput])

  const effectiveOrgs = useMemo<QuiboOrgSummary[]>(
    () =>
      activeComputer.isAllMachines
        ? withFleetNeedsYouCounts(mergeFleetOrgs(live.orgs, fleet), workItemsInput)
        : live.orgs,
    [activeComputer.isAllMachines, live.orgs, fleet, workItemsInput]
  )

  const activeOrg = useMemo(
    () => effectiveOrgs.find((o) => o.name === selectedOrgName) ?? effectiveOrgs[0] ?? null,
    [effectiveOrgs, selectedOrgName]
  )

  return {
    computers,
    activeComputer,
    target,
    selectComputer,
    orgs: effectiveOrgs,
    orgsLoading,
    orgsError: orgsFailed
      ? t(
          'quibo.shell.orgsError',
          'Could not reach the selected computer. Make sure Quibo is running there and try again.'
        )
      : null,
    activeOrg,
    selectOrg,
    section,
    setSection,
    snapshot: live.snapshot,
    workItems,
    needsYouCount: activeComputer.isAllMachines
      ? countNeedsYou(workItems)
      : (activeOrg?.needsYouCount ?? 0),
    health: live.health,
    healthChecking: connection === 'connected' ? healthChecking : connection === 'connecting',
    fleet,
    automations,
    claudeLimits,
    busyActionId,
    actionNotice,
    lastSyncedAt,
    refreshAll: async () => {
      await Promise.all([refreshAll(), refreshFleet()])
    },
    decideApproval,
    launchTicket
  }
}

export type QuiboShellState = ReturnType<typeof useQuiboShellState>
