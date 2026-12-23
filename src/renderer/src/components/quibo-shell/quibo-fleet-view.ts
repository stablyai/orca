import type { QuiboOrgSnapshot, QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import { ALL_MACHINES_ID, type QuiboMachineOverview } from './quibo-shell-types'

export const LOCAL_ID = 'local'

export function pickDefaultOrg(
  orgs: readonly QuiboOrgSummary[],
  current: string | null
): string | null {
  if (current && orgs.some((o) => o.name === current)) {
    return current
  }
  const lh = orgs.find((o) => o.name.toLowerCase().includes('learning heroes'))
  return lh?.name ?? orgs[0]?.name ?? null
}

const isPending = ({ computer, orgsChecked }: QuiboMachineOverview): boolean =>
  computer.connection === 'connecting' || (computer.connection === 'connected' && !orgsChecked)

/** Every organisation once by name, this computer's first. */
export function mergeFleetOrgs(fleet: readonly QuiboMachineOverview[]): QuiboOrgSummary[] {
  const byName = new Map<string, QuiboOrgSummary>()
  for (const org of fleet.flatMap((entry) => entry.orgs)) {
    const known = byName.get(org.name)
    if (!known || (!known.online && org.online)) {
      byName.set(org.name, org)
    }
  }
  return [...byName.values()]
}

/**
 * What the app shows until the person picks a computer: every one when another is paired. This
 * computer alone without a pairing, or when nothing paired answers and there is no organisation.
 */
export function startComputerId(fleet: readonly QuiboMachineOverview[]): string {
  const paired = fleet.filter(({ computer }) => !computer.isLocal)
  const local = fleet.find(({ computer }) => computer.isLocal)
  const unreachable = paired.every(
    ({ computer, orgs }) => computer.connection === 'offline' && orgs.length === 0
  )
  const localIsEmpty = local?.orgsAnswered === true && local.orgs.length === 0
  return paired.length === 0 || (unreachable && localIsEmpty) ? LOCAL_ID : ALL_MACHINES_ID
}

export type QuiboFleetView = {
  orgs: QuiboOrgSummary[]
  orgName: string | null
  /** The computer that answers and acts for the organisation. */
  home: QuiboMachineOverview | null
  snapshot: QuiboOrgSnapshot | null
  loading: boolean
  /** No computer could say which organisations it has. */
  failed: boolean
}

/** All Machines as one screen: the organisations of every computer, and where the selected one lives. */
export function readFleetView(
  fleet: readonly QuiboMachineOverview[],
  selectedOrgName: string | null
): QuiboFleetView {
  const orgs = mergeFleetOrgs(fleet)
  const local = fleet.find(({ computer }) => computer.isLocal)
  const listed = orgs.some(({ name }) => name === selectedOrgName)
  // Why: a computer that did not answer may still have it, so only full answers undo the choice.
  const gone = !listed && fleet.every(({ orgsAnswered }) => orgsAnswered === true)
  const firstOrg = (): string | null =>
    local && isPending(local)
      ? null
      : (pickDefaultOrg(local?.orgs ?? [], null) ?? pickDefaultOrg(orgs, null))
  const orgName = selectedOrgName && !gone ? selectedOrgName : firstOrg()

  const holders = fleet.flatMap((entry) => {
    const org = entry.orgs.find(({ name }) => name === orgName)
    return org ? [{ entry, org }] : []
  })
  const connected = holders.filter(({ entry }) => entry.computer.connection === 'connected')
  const home =
    (connected.find(({ org }) => org.online) ?? connected[0] ?? holders[0])?.entry ?? null
  const pending = fleet.some(isPending)
  return {
    orgs,
    orgName,
    home,
    snapshot: home?.snapshot?.org.name === orgName ? home.snapshot : null,
    loading: orgs.length === 0 && pending,
    failed: orgs.length === 0 && !pending && !fleet.some(({ orgsAnswered }) => orgsAnswered)
  }
}
