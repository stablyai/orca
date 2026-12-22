import type { QuiboOrgSnapshot, QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'

export type OtherOrgRead = {
  orgName: string
  /** The last snapshot when it is still current; null means read it again. */
  kept: QuiboOrgSnapshot | null
}

/** The non-selected orgs whose snapshots feed badges, and which of them must be read again. */
export function planOtherOrgReads(
  orgs: readonly QuiboOrgSummary[],
  selectedOrgName: string | null,
  last: readonly QuiboOrgSnapshot[]
): OtherOrgRead[] {
  return orgs
    .filter((org) => org.name !== selectedOrgName && org.needsYouCount > 0)
    .map(({ name, needsYouMarker }) => ({
      orgName: name,
      // Why: hosts that send no marker cannot tell a swapped item from an unchanged count.
      kept:
        (needsYouMarker &&
          last.find(({ org }) => org.name === name && org.needsYouMarker === needsYouMarker)) ||
        null
    }))
}
