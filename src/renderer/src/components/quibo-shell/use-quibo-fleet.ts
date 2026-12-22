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
import { allMachinesTarget, liveReadings } from './quibo-computer-readings'
import {
  ALL_MACHINES_ID,
  type QuiboClaudeLimits,
  type QuiboComputerOption,
  type QuiboMachineOverview
} from './quibo-shell-types'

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
  snapshot: null,
  otherOrgSnapshots: [],
  claudeLimits: EMPTY_LIMITS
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

  const readComputer = useCallback(
    async ({ id, target }: QuiboComputerOption): Promise<void> => {
      const apply = (patch: Partial<MachineReadings>): void =>
        setReadings((prev) => ({ ...prev, [id]: { ...(prev[id] ?? NO_READINGS), ...patch } }))
      const readOrgs = async (): Promise<void> => {
        const orgs = await listQuiboOrgsRpc(target).catch(() => [])
        apply({ orgs })
        const orgName = pickFleetOrg(orgs, preferredOrgName)
        const loadSnapshot = (name: string): Promise<QuiboOrgSnapshot | null> =>
          getQuiboOrgSnapshotRpc(target, name).catch(() => null)
        // Why: other orgs' snapshots feed their badges; only orgs with something waiting are read.
        const [snapshot, ...others] = await Promise.all([
          orgName ? loadSnapshot(orgName) : null,
          ...orgs
            .filter((org) => org.name !== orgName && org.needsYouCount > 0)
            .map((org) => loadSnapshot(org.name))
        ])
        if (preferredOrgRef.current === preferredOrgName) {
          apply({ snapshot, otherOrgSnapshots: others.filter((other) => other !== null) })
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
  const refreshFleet = useCallback(async () => {
    await Promise.all(physicalComputers.map(readComputer))
  }, [physicalComputers, readComputer])

  const refreshFleetComputer = useCallback(
    async (computerId: string) => {
      const computer = physicalComputers.find((c) => c.id === computerId)
      if (computer) {
        await readComputer(computer)
      }
    },
    [physicalComputers, readComputer]
  )

  useEffect(() => {
    void refreshFleet()
    const uninstall = installWindowVisibilityInterval({
      run: () => void refreshFleet(),
      intervalMs: FLEET_POLL_MS,
      slowWhileUnfocused: true
    })
    return () => uninstall()
  }, [refreshFleet])

  const fleet = useMemo<QuiboMachineOverview[]>(
    () =>
      physicalComputers.map((computer) => {
        const { healthChecked, ...reading } = readings[computer.id] ?? NO_READINGS
        const live = liveReadings(computer.connection, reading)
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
