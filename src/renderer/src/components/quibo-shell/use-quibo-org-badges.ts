import { useMemo } from 'react'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import type { QuiboOrgReading } from './quibo-agent-owner'
import { collectQuiboAttention, type QuiboAttention } from './quibo-attention-items'
import type { QuiboMachineOverview } from './quibo-shell-types'
import type { QuiboShellState } from './use-quibo-shell-state'
import { collectQuiboWorkItems } from './quibo-work-items'

/** Null when it is not known whether anything needs a person. */
export type QuiboOrgBadges = ReadonlyMap<string, number | null>

/** What the bell would list for an organisation that is not selected. */
function otherOrgAttention(
  org: QuiboOrgSummary,
  computers: readonly QuiboMachineOverview[],
  readings: readonly QuiboOrgReading[]
): QuiboAttention {
  const fleet = computers
    .filter(({ orgs }) => orgs.some(({ name }) => name === org.name))
    .map((entry) => ({
      ...entry,
      snapshot:
        readings.find(
          ({ computerId, snapshot }) =>
            computerId === entry.computer.id && snapshot.org.name === org.name
        )?.snapshot ?? null
    }))
  const physicalComputers = fleet.map(({ computer }) => computer)
  return collectQuiboAttention({
    activeComputer: { ...physicalComputers[0], isAllMachines: true },
    activeOrg: org,
    orgsLoading: false,
    orgsFailed: false,
    snapshot: null,
    fleet,
    workItems: collectQuiboWorkItems({ allMachines: true, fleet, loaded: null, physicalComputers })
  })
}

/** How many things need a person per organisation, counted as the bell counts them. */
export function useQuiboOrgBadges(
  { orgs, activeOrg, activeComputer, fleet }: QuiboShellState,
  attention: QuiboAttention,
  readings: readonly QuiboOrgReading[]
): QuiboOrgBadges {
  return useMemo(() => {
    const inScope = fleet.filter(
      ({ computer }) => activeComputer.isAllMachines || computer.id === activeComputer.id
    )
    return new Map(
      orgs.map((org) => {
        if (org.name === activeOrg?.name) {
          const own = attention.items.filter(
            ({ source }) => !source || source.orgName === org.name
          ).length
          return [org.name, own || (attention.unread.length > 0 ? null : 0)]
        }
        const { items, unread } = otherOrgAttention(org, inScope, readings)
        // The summary is read more often than the tickets behind the other groups.
        const count = org.needsYouCount + items.filter(({ group }) => group !== 'approvals').length
        return [org.name, count || (!org.online || unread.length > 0 ? null : 0)]
      })
    )
  }, [orgs, activeOrg, activeComputer, fleet, attention, readings])
}
