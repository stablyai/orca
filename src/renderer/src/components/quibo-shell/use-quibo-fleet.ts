import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Translate } from '@/i18n/use-translate'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getQuiboClaudeLimitsRpc, UNKNOWN_CLAUDE_LIMITS } from './quibo-claude-limits'
import {
  getQuiboMachineHealthRpc,
  getQuiboOrgSnapshotRpc,
  listQuiboOrgsRpc
} from './quibo-runtime-client'
import type { QuiboOrgSnapshot } from '../../../../shared/quibo/control-room-types'
import { dropOrgItems, dropSnapshotItems, liveReadings } from './quibo-computer-readings'
import { pickDefaultOrg } from './quibo-fleet-view'
import { planOtherOrgReads } from './quibo-other-org-snapshots'
import {
  ALL_MACHINES_ID,
  type QuiboComputerOption,
  type QuiboMachineOverview
} from './quibo-shell-types'
import { withWaitingAgents, withWaitingWorkers } from './quibo-waiting-agents'

const FLEET_POLL_MS = 12_000

type MachineReadings = Omit<QuiboMachineOverview, 'computer' | 'healthChecking'> & {
  healthChecked: boolean
}

const NO_READINGS: MachineReadings = {
  health: null,
  healthChecked: false,
  orgs: [],
  orgsAnswered: false,
  orgsChecked: false,
  orgsReadAt: null,
  snapshot: null,
  otherOrgSnapshots: [],
  claudeLimits: UNKNOWN_CLAUDE_LIMITS
}

function dropReadingItems(reading: MachineReadings): MachineReadings {
  return {
    ...reading,
    orgs: reading.orgs.map(dropOrgItems),
    snapshot: reading.snapshot && dropSnapshotItems(reading.snapshot),
    otherOrgSnapshots: []
  }
}

export function useQuiboFleet(
  physicalComputers: readonly QuiboComputerOption[],
  preferredOrgName: string | null
): {
  fleet: readonly QuiboMachineOverview[]
  refreshFleet: () => Promise<void>
  /** Reads every organisation of the computer again. */
  refreshFleetComputer: (computerId: string) => Promise<void>
  /** Like one round of the poll, on one computer. */
  readFleetComputer: (computerId: string) => Promise<void>
} {
  const [readings, setReadings] = useState<Readonly<Record<string, MachineReadings>>>({})
  const preferredOrgRef = useRef(preferredOrgName)
  useEffect(() => {
    preferredOrgRef.current = preferredOrgName
  }, [preferredOrgName])

  const requestCountRef = useRef(0)
  const shownRequestRef = useRef(new Map<string, number>())
  const lastOtherOrgsRef = useRef(new Map<string, readonly QuiboOrgSnapshot[]>())
  const runningReadsRef = useRef(new Map<string, Map<string, Promise<QuiboOrgSnapshot | null>>>())

  const readComputer = useCallback(
    async ({ id, target, connection }: QuiboComputerOption, rereadAll: boolean): Promise<void> => {
      const apply = (patch: Partial<MachineReadings>): void =>
        setReadings((prev) => ({ ...prev, [id]: { ...(prev[id] ?? NO_READINGS), ...patch } }))
      // Why: forget a dropped computer's items, so a reconnect does not show them before fresh ones arrive.
      if (connection !== 'connected') {
        runningReadsRef.current.delete(id)
        setReadings((prev) => (prev[id] ? { ...prev, [id]: dropReadingItems(prev[id]) } : prev))
      }
      const request = ++requestCountRef.current
      // Why: a slow poll that started before an action must not bring the acted-on item back.
      const isNewest = (): boolean => request > (shownRequestRef.current.get(id) ?? 0)
      const readOrgs = async (): Promise<void> => {
        const answer = await listQuiboOrgsRpc(target).catch(() => null)
        const orgs = answer ?? []
        if (isNewest()) {
          // Why: a failed read keeps the organisations' names, so the selected one is not swapped, but no counts.
          setReadings((prev) => {
            const last = prev[id] ?? NO_READINGS
            return {
              ...prev,
              [id]: {
                ...last,
                orgs: answer ?? last.orgs.map(dropOrgItems),
                orgsAnswered: answer !== null,
                orgsChecked: true,
                orgsReadAt: answer ? Date.now() : last.orgsReadAt
              }
            }
          })
        }
        const orgName = pickDefaultOrg(orgs, preferredOrgName)
        const loadSnapshot = (name: string): Promise<QuiboOrgSnapshot | null> =>
          getQuiboOrgSnapshotRpc(target, name).catch(() => null)
        // Why: other orgs' snapshots feed their badges; only ones whose waiting items changed are read.
        const last = rereadAll ? [] : (lastOtherOrgsRef.current.get(id) ?? [])
        const running =
          runningReadsRef.current.get(id) ?? new Map<string, Promise<QuiboOrgSnapshot | null>>()
        runningReadsRef.current.set(id, running)
        // Why: a reconnect starts several readings at once, and each would read the same change.
        const loadOther = (name: string): Promise<QuiboOrgSnapshot | null> => {
          const marker = orgs.find((org) => org.name === name)?.needsYouMarker
          if (rereadAll || !marker) {
            return loadSnapshot(name)
          }
          const key = JSON.stringify([name, marker])
          const read = running.get(key) ?? loadSnapshot(name).finally(() => running.delete(key))
          running.set(key, read)
          return read
        }
        const [snapshot, ...others] = await Promise.all([
          orgName ? loadSnapshot(orgName) : null,
          ...planOtherOrgReads(orgs, orgName, last).map(
            (read) => read.kept ?? loadOther(read.orgName)
          )
        ])
        if (preferredOrgRef.current === preferredOrgName && isNewest()) {
          shownRequestRef.current.set(id, request)
          const otherOrgSnapshots = others.filter((other) => other !== null)
          lastOtherOrgsRef.current.set(id, otherOrgSnapshots)
          setReadings((prev) => {
            const last = prev[id] ?? NO_READINGS
            // Why: without an answer the organisation stays on screen as unreachable, not as empty.
            const shown = answer ? snapshot : last.snapshot && dropSnapshotItems(last.snapshot)
            return { ...prev, [id]: { ...last, snapshot: shown, otherOrgSnapshots } }
          })
        }
      }
      await Promise.all([
        getQuiboMachineHealthRpc(target)
          .catch(() => null)
          .then((health) => apply({ health, healthChecked: true })),
        readOrgs(),
        getQuiboClaudeLimitsRpc(target)
          .catch(() => UNKNOWN_CLAUDE_LIMITS)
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

  const readOne = useCallback(
    async (computerId: string, rereadAll: boolean) => {
      const computer = physicalComputers.find((c) => c.id === computerId)
      if (computer) {
        await readComputer(computer, rereadAll)
      }
    },
    [physicalComputers, readComputer]
  )
  const refreshFleetComputer = useCallback((id: string) => readOne(id, true), [readOne])
  const readFleetComputer = useCallback((id: string) => readOne(id, false), [readOne])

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
        const live = {
          ...read,
          orgs,
          health: withWaitingWorkers(read.health, orgs),
          claudeLimits:
            computer.connection === 'connected' ? read.claudeLimits : UNKNOWN_CLAUDE_LIMITS
        }
        // A failed read while the computer is still connecting does not mean its engine is offline.
        const pending =
          computer.connection === 'connecting' ||
          (computer.connection === 'connected' && !healthChecked)
        return { computer, ...live, healthChecking: live.health === null && pending }
      }),
    [physicalComputers, readings]
  )

  return { fleet, refreshFleet, refreshFleetComputer, readFleetComputer }
}

export function buildAllMachinesOption(
  physicalComputers: readonly QuiboComputerOption[],
  target: RuntimeClientTarget,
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
    target,
    online: anyOnline,
    connection: anyOnline ? 'connected' : 'offline',
    transport: 'network',
    isLocal: false,
    isAllMachines: true,
    address: null
  }
}
