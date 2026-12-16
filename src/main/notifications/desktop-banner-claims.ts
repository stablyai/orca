type DesktopBannerClaim = { displayed: boolean; shown: boolean; owner: object }

/** Ids this desktop reserved or showed a banner for; `owner` is the reservation that holds one. */
export function createDesktopBannerClaims(maxClaims: number) {
  const claims = new Map<string, DesktopBannerClaim>()
  return {
    claim: (notificationId: string, displayed: boolean, owner: object): void => {
      const previous = claims.get(notificationId)
      claims.delete(notificationId)
      claims.set(notificationId, {
        displayed: displayed || previous?.displayed === true,
        shown: previous?.shown === true,
        owner
      })
      const oldest = claims.keys().next().value
      if (claims.size > maxClaims && oldest !== undefined) {
        claims.delete(oldest)
      }
    },
    markShown: (notificationId: string): void => {
      const claim = claims.get(notificationId)
      if (claim) {
        claim.shown = true
      }
    },
    /** The OS failed a shown banner: later copies may retry it. */
    failShown: (notificationId: string): void => {
      if (claims.get(notificationId)?.shown) {
        claims.delete(notificationId)
      }
    },
    /** A reservation evicted or cancelled before its banner leaves nothing to dedupe against. */
    release: (notificationId: string, owner: object): void => {
      const claim = claims.get(notificationId)
      if (claim?.owner === owner && !claim.shown) {
        claims.delete(notificationId)
      }
    },
    /** Already claimed, and one side is a displayed completion. */
    isDuplicate: (notificationId: string | undefined, displayed: boolean): boolean => {
      const claim = notificationId === undefined ? undefined : claims.get(notificationId)
      return claim !== undefined && (claim.displayed || displayed)
    }
  }
}
