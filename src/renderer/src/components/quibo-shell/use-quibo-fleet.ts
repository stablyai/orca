import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Translate } from '@/i18n/use-translate'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import {
  getQuiboClaudeLimitsRpc,
  getQuiboMachineHealthRpc,
  getQuiboOrgSnapshotRpc,
  listQuiboOrgsRpc
} from './quibo-runtime-client'
import type { QuiboOrgSnapshot, QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import {
  allMachinesTarget,
  dropOrgItems,
  dropSnapshotItems,
  liveReadings
} from './quibo-computer-readings'
import { planOtherOrgReads } from './quibo-other-org-snapshots'
import {
  ALL_MACHINES_ID,
  type QuiboClaudeLimits,
  type QuiboComputerOption,
  type QuiboMachineOverview
} from './quibo-shell-types'
import { withWaitingAgents, withWaitingWorkers } from './quibo-waiting-agents'

const FLEET_POLL_MS = 12_000

const EMPTY_LIMITS: QuiboClaudeLimits = {
  fiveHourPercent: null,
  fiveHourReset: null,
  weeklyPercent: null,
  weeklyReset: null
}

type MachineReadings = Omit<QuiboMachineOverview, 'computer' | 'healthChecking'> & {
  healthChecked: boolean
}

const NO_READINGS: MachineReadings = {
  health: null,
  healthChecked: false,
  orgs: [],
  orgsAnswered: false,
  snapshot: null,
  otherOrgSnapshots: [],
  claudeLimits: EMPTY_LIMITS
}

function dropReadingItems(reading: MachineReadings): MachineReadings {
  return {
    ...reading,
    orgs: reading.orgs.map(dropOrgItems),
    snapshot: reading.snapshot && dropSnapshotItems(reading.snapshot),
    otherOrgSnapshots: []
  }
}

function pickFleetOrg(
  orgs: readonly QuiboOrgSummary[],
  preferredOrgName: string | null
): string | null {
  return (
    (preferredOrgName && orgs.find((o) => o.name === preferredOrgName)?.name) ??
    orgs.find((o) => o.name.toLowerCase().includes('learning heroes'))?.name ??
    orgs[0]?.name ??
    null
  )
}

export function useQuiboFleet(
  physicalComputers: readonly QuiboComputerOption[],
  preferredOrgName: string | null
): {
  fleet: readonly QuiboMachineOverview[]
  refreshFleet: () => Promise<void>
  refreshFleetComputer: (computerId: string) => Promise<void>
} {
  const [readings, setReadings] = useState<Readonly<Record<string, MachineReadings>>>({})
  const preferredOrgRef = useRef(preferredOrgName)
  useEffect(() => {
    preferredOrgRef.current = preferredOrgName
  }, [preferredOrgName])

  const requestCountRef = useRef(0)
  const shownRequestRef = useRef(new Map<string, number>())
  const lastOtherOrgsRef = useRef(new Map<string, readonly QuiboOrgSnapshot[]>())

  const readComputer = useCallback(
    async ({ id, target, connection }: QuiboComputerOption, rereadAll: boolean): Promise<void> => {
      const apply = (patch: Partial<MachineReadings>): void =>
        setReadings((prev) => ({ ...prev, [id]: { ...(prev[id] ?? NO_READINGS), ...patch } }))
      // Why: forget a dropped computer's items, so a reconnect does not show them before fresh ones arrive.
      if (connection !== 'connected') {
        setReadings((prev) => (prev[id] ? { ...prev, [id]: dropReadingItems(prev[id]) } : prev))
      }
      const request = ++requestCountRef.current
      // Why: a slow poll that started before an action must not bring the acted-on item back.
      const isNewest = (): boolean => request > (shownRequestRef.current.get(id) ?? 0)
      const readOrgs = async (): Promise<void> => {
        const answer = await listQuiboOrgsRpc(target).catch(() => null)
        const orgs = answer ?? []
        if (isNewest()) {
          apply({ orgs, orgsAnswered: answer !== null })
        }
        const orgName = pickFleetOrg(orgs, preferredOrgName)
        const loadSnapshot = (name: string): Promise<QuiboOrgSnapshot | null> =>
          getQuiboOrgSnapshotRpc(target, name).catch(() => null)
        // Why: other orgs' snapshots feed their badges; only ones whose waiting items changed are read.
        const last = rereadAll ? [] : (lastOtherOrgsRef.current.get(id) ?? [])
        const [snapshot, ...others] = await Promise.all([
          orgName ? loadSnapshot(orgName) : null,
          ...planOtherOrgReads(orgs, orgName, last).map(
            (read) => read.kept ?? loadSnapshot(read.orgName)
          )
        ])
        if (preferredOrgRef.current === preferredOrgName && isNewest()) {
          shownRequestRef.current.set(id, request)
          const otherOrgSnapshots = others.filter((other) => other !== null)
          lastOtherOrgsRef.current.set(id, otherOrgSnapshots)
          apply({ snapshot, otherOrgSnapshots })
        }
      }
      await Promise.all([
        getQuiboMachineHealthRpc(target)
          .catch(() => null)
          .then((health) => apply({ health, healthChecked: true })),
        readOrgs(),
        getQuiboClaudeLimitsRpc(target)
          .catch(() => EMPTY_LIMITS)
          .then((claudeLimits) => apply({ claudeLimits }))
      ])
    },
    [preferredOrgName]
  )

  // Each reading lands on its own, so one slow computer never holds back the others.
  const readFleet = useCallback(
    async (rereadAll: boolean) => {
      await Promise.all(physicalComputers.map((computer) => readComputer(computer, rereadAll)))
    },
    [physicalComputers, readComputer]
  )
  const refreshFleet = useCallback(() => readFleet(true), [readFleet])

  const refreshFleetComputer = useCallback(
    async (computerId: string) => {
      const computer = physicalComputers.find((c) => c.id === computerId)
      if (computer) {
        await readComputer(computer, true)
      }
    },
    [physicalComputers, readComputer]
  )

  useEffect(() => {
    void readFleet(false)
    const uninstall = installWindowVisibilityInterval({
      run: () => void readFleet(false),
      intervalMs: FLEET_POLL_MS,
      slowWhileUnfocused: true
    })
    return () => uninstall()
  }, [readFleet])

  const fleet = useMemo<QuiboMachineOverview[]>(
    () =>
      physicalComputers.map((computer) => {
        const { healthChecked, ...reading } = readings[computer.id] ?? NO_READINGS
        const read = liveReadings(computer.connection, reading)
        const orgs = withWaitingAgents(read.orgs, [read.snapshot, ...read.otherOrgSnapshots])
        const live = { ...read, orgs, health: withWaitingWorkers(read.health, orgs) }
        // A failed read while the computer is still connecting does not mean its engine is offline.
        const pending =
          computer.connection === 'connecting' ||
          (computer.connection === 'connected' && !healthChecked)
        return { computer, ...live, healthChecking: live.health === null && pending }
      }),
    [physicalComputers, readings]
  )

  return { fleet, refreshFleet, refreshFleetComputer }
}

export function buildAllMachinesOption(
  physicalComputers: readonly QuiboComputerOption[],
  t: Translate
): QuiboComputerOption {
  const anyOnline = physicalComputers.some((c) => c.online)
  const count = physicalComputers.length
  return {
    id: ALL_MACHINES_ID,
    label: t('quibo.shell.computers.allMachines', 'All Machines'),
    subtitle: t('quibo.shell.computers.count', '{{count}} computers', {
      count,
      defaultValue_one: '{{count}} computer'
    }),
    target: allMachinesTarget(physicalComputers),
    online: anyOnline,
    connection: anyOnline ? 'connected' : 'offline',
    transport: 'network',
    isLocal: false,
    isAllMachines: true,
    address: null
  }
}

export function mergeFleetOrgs(
  orgs: readonly QuiboOrgSummary[],
  fleet: readonly QuiboMachineOverview[]
): QuiboOrgSummary[] {
  const byName = new Map<string, QuiboOrgSummary>()
  for (const org of orgs) {
    byName.set(org.name, org)
  }
  for (const entry of fleet) {
    for (const org of entry.orgs) {
      if (!byName.has(org.name)) {
        byName.set(org.name, org)
      }
    }
  }
  return Array.from(byName.values())
}
