import { useCallback, useEffect, useState } from 'react'
import type { Translate } from '@/i18n/use-translate'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import {
  getQuiboClaudeLimitsRpc,
  getQuiboMachineHealthRpc,
  getQuiboOrgSnapshotRpc,
  listQuiboOrgsRpc
} from './quibo-runtime-client'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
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

async function fetchMachineOverview(
  computer: QuiboComputerOption,
  preferredOrgName: string | null
): Promise<QuiboMachineOverview> {
  const [health, orgs, claudeLimits] = await Promise.all([
    getQuiboMachineHealthRpc(computer.target).catch(() => null),
    listQuiboOrgsRpc(computer.target).catch(() => []),
    getQuiboClaudeLimitsRpc(computer.target).catch(() => EMPTY_LIMITS)
  ])
  const chosenOrg =
    (preferredOrgName && orgs.find((o) => o.name === preferredOrgName)?.name) ??
    orgs.find((o) => o.name.toLowerCase().includes('learning heroes'))?.name ??
    orgs[0]?.name ??
    null
  const snapshot = chosenOrg
    ? await getQuiboOrgSnapshotRpc(computer.target, chosenOrg).catch(() => null)
    : null
  return { computer, health, orgs, snapshot, claudeLimits }
}

export function useQuiboFleet(
  physicalComputers: readonly QuiboComputerOption[],
  preferredOrgName: string | null
): {
  fleet: readonly QuiboMachineOverview[]
  refreshFleet: () => Promise<readonly QuiboMachineOverview[]>
} {
  const [fleet, setFleet] = useState<QuiboMachineOverview[]>([])

  const refreshFleet = useCallback(async () => {
    const next = await Promise.all(
      physicalComputers.map((computer) => fetchMachineOverview(computer, preferredOrgName))
    )
    setFleet(next)
    return next
  }, [physicalComputers, preferredOrgName])

  useEffect(() => {
    void refreshFleet()
    const uninstall = installWindowVisibilityInterval({
      run: () => void refreshFleet(),
      intervalMs: FLEET_POLL_MS,
      slowWhileUnfocused: true
    })
    return () => uninstall()
  }, [refreshFleet])

  return { fleet, refreshFleet }
}

export function buildAllMachinesOption(
  physicalComputers: readonly QuiboComputerOption[],
  t: Translate
): QuiboComputerOption {
  const primary = physicalComputers.length > 1 ? physicalComputers[1] : physicalComputers[0]
  const anyOnline = physicalComputers.some((c) => c.online)
  const count = physicalComputers.length
  return {
    id: ALL_MACHINES_ID,
    label: t('quibo.shell.computers.allMachines', 'All Machines'),
    subtitle: t('quibo.shell.computers.count', '{{count}} computers', {
      count,
      defaultValue_one: '{{count}} computer'
    }),
    target: primary.target,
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
