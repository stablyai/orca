import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type {
  QuiboActionResult,
  QuiboMachineHealth,
  QuiboOrgSnapshot,
  QuiboOrgSummary
} from '../../../../shared/quibo/control-room-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  computerConnectionSignature,
  computerSubtitle,
  computerTransport,
  parseComputerConnectionSignature
} from './quibo-computer-connection'
import {
  decideQuiboApprovalRpc,
  getQuiboClaudeLimitsRpc,
  getQuiboMachineHealthRpc,
  getQuiboOrgSnapshotRpc,
  launchQuiboTicketRpc,
  listQuiboAutomationsRpc,
  listQuiboOrgsRpc
} from './quibo-runtime-client'
import type {
  QuiboAutomationSummary,
  QuiboClaudeLimits,
  QuiboComputerOption,
  QuiboSectionId
} from './quibo-shell-types'
import { buildAllMachinesOption, mergeFleetOrgs, useQuiboFleet } from './use-quibo-fleet'

const POLL_MS = 10_000
const LOCAL_ID = 'local'

const EMPTY_CLAUDE_LIMITS: QuiboClaudeLimits = {
  fiveHourPercent: null,
  fiveHourReset: null,
  weeklyPercent: null,
  weeklyReset: null
}

function pickDefaultOrg(orgs: readonly QuiboOrgSummary[], current: string | null): string | null {
  if (current && orgs.some((o) => o.name === current)) {
    return current
  }
  const lh = orgs.find((o) => o.name.toLowerCase().includes('learning heroes'))
  return lh?.name ?? orgs[0]?.name ?? null
}

export function useQuiboShellState() {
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
  const [orgsError, setOrgsError] = useState<string | null>(null)
  const [snapshot, setSnapshot] = useState<QuiboOrgSnapshot | null>(null)
  const [health, setHealth] = useState<QuiboMachineHealth | null>(null)
  const [automations, setAutomations] = useState<QuiboAutomationSummary[]>([])
  const [claudeLimits, setClaudeLimits] = useState<QuiboClaudeLimits>(EMPTY_CLAUDE_LIMITS)
  const [busyActionId, setBusyActionId] = useState<string | null>(null)
  const [actionNotice, setActionNotice] = useState<string | null>(null)
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null)
  const autoSwitchedRemoteRef = useRef(false)

  const physicalComputers = useMemo<QuiboComputerOption[]>(() => {
    const list: QuiboComputerOption[] = [
      {
        id: LOCAL_ID,
        label: 'This computer',
        subtitle: 'Local',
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
  }, [runtimeEnvironments, connectionSignature])

  const computers = useMemo<QuiboComputerOption[]>(
    () => [buildAllMachinesOption(physicalComputers), ...physicalComputers],
    [physicalComputers]
  )

  const { fleet, refreshFleet } = useQuiboFleet(physicalComputers, selectedOrgName)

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
  const computersRef = useRef(computers)
  useEffect(() => {
    computersRef.current = computers
  }, [computers])

  const refreshAll = useCallback(async () => {
    try {
      let controlTarget: RuntimeClientTarget = target
      let nextOrgs: QuiboOrgSummary[]
      try {
        nextOrgs = await listQuiboOrgsRpc(target)
      } catch (err) {
        if (target.kind === 'environment') {
          controlTarget = { kind: 'local' }
          nextOrgs = await listQuiboOrgsRpc(controlTarget)
        } else {
          throw err
        }
      }
      const [nextHealth, nextAutomations, nextLimits] = await Promise.all([
        getQuiboMachineHealthRpc(controlTarget).catch(() => null),
        listQuiboAutomationsRpc(target).catch(() => []),
        getQuiboClaudeLimitsRpc(target).catch(() => EMPTY_CLAUDE_LIMITS)
      ])
      setOrgs(nextOrgs)
      setOrgsError(null)
      setOrgsLoading(false)
      if (nextHealth) {
        setHealth(nextHealth)
      }
      setAutomations(nextAutomations)
      setClaudeLimits(nextLimits)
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

      const chosenOrg = pickDefaultOrg(nextOrgs, selectedOrgName)
      if (chosenOrg !== selectedOrgName) {
        setSelectedOrgName(chosenOrg)
      }
      if (chosenOrg) {
        const snap = await getQuiboOrgSnapshotRpc(controlTarget, chosenOrg).catch(() => null)
        if (snap) {
          setSnapshot(snap)
        }
      } else {
        setSnapshot(null)
      }
    } catch {
      setOrgsLoading(false)
      setOrgsError(
        'Could not reach the selected computer. Make sure Quibo is running there and try again.'
      )
    }
  }, [target, selectedHostId, selectedOrgName])

  useEffect(() => {
    setOrgsLoading(true)
    setSnapshot(null)
    void refreshAll()
    const uninstall = installWindowVisibilityInterval({
      run: () => void refreshAll(),
      intervalMs: POLL_MS,
      slowWhileUnfocused: true
    })
    return () => uninstall()
  }, [refreshAll])

  const selectComputer = useCallback((hostId: string) => {
    setSelectedHostId(hostId)
    setSelectedOrgName(null)
    setSnapshot(null)
    setOrgs([])
    setOrgsError(null)
  }, [])

  const selectOrg = useCallback(
    (orgName: string) => {
      setSelectedOrgName(orgName)
      void getQuiboOrgSnapshotRpc(target, orgName)
        .then((snap) => setSnapshot(snap))
        .catch(() => {})
    },
    [target]
  )

  const decideApproval = useCallback(
    async (approvalId: string, decision: 'approved' | 'rejected'): Promise<QuiboActionResult> => {
      if (!selectedOrgName) {
        return { ok: false, error: 'Select an organisation first.' }
      }
      setBusyActionId(approvalId)
      setActionNotice(null)
      try {
        const result = await decideQuiboApprovalRpc(target, {
          orgName: selectedOrgName,
          approvalId,
          decision
        })
        if (result.ok) {
          setActionNotice(decision === 'approved' ? 'Approved.' : 'Rejected.')
          await refreshAll()
        } else if (result.error) {
          setActionNotice(result.error)
        }
        return result
      } finally {
        setBusyActionId(null)
      }
    },
    [target, selectedOrgName, refreshAll]
  )

  const launchTicket = useCallback(
    async (ticketId: string): Promise<QuiboActionResult> => {
      if (!selectedOrgName) {
        return { ok: false, error: 'Select an organisation first.' }
      }
      setBusyActionId(ticketId)
      setActionNotice(null)
      try {
        const result = await launchQuiboTicketRpc(target, {
          orgName: selectedOrgName,
          ticketId
        })
        if (result.ok) {
          setActionNotice('Launched ticket.')
          await refreshAll()
        } else if (result.error) {
          setActionNotice(result.error)
        }
        return result
      } finally {
        setBusyActionId(null)
      }
    },
    [target, selectedOrgName, refreshAll]
  )

  const effectiveOrgs = useMemo<QuiboOrgSummary[]>(
    () => (activeComputer.isAllMachines ? mergeFleetOrgs(orgs, fleet) : orgs),
    [activeComputer.isAllMachines, orgs, fleet]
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
    orgsError,
    activeOrg,
    selectOrg,
    section,
    setSection,
    snapshot,
    health,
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
