/** `owner`: the reservation still waiting to submit; `shownBy`: the attempt whose banner was shown. */
type DesktopBannerClaim = { displayed: boolean; owner?: object; shownBy?: object }

/** Ids this desktop reserved or showed a banner for. */
export function createDesktopBannerClaims(maxClaims: number) {
  const claims = new Map<string, DesktopBannerClaim>()
  const dropIfEmpty = (notificationId: string, claim: DesktopBannerClaim): void => {
    if (!claim.owner && !claim.shownBy && claims.get(notificationId) === claim) {
      claims.delete(notificationId)
    }
  }
  return {
    claim: (notificationId: string, displayed: boolean, owner: object): void => {
      const previous = claims.get(notificationId)
      claims.delete(notificationId)
      claims.set(notificationId, {
        displayed: displayed || previous?.displayed === true,
        owner,
        shownBy: previous?.shownBy
      })
      const oldest = claims.keys().next().value
      if (claims.size > maxClaims && oldest !== undefined) {
        claims.delete(oldest)
      }
    },
    markShown: (notificationId: string): void => {
      const claim = claims.get(notificationId)
      if (claim) {
        claim.shownBy = claim.owner ?? claim.shownBy ?? {}
      }
    },
    /** Call before submitting; the result withdraws only this attempt's shown banner if the OS fails it. */
    attempt: (notificationId: string): (() => void) => {
      const attempt = claims.get(notificationId)?.owner
      return () => {
        const claim = claims.get(notificationId)
        if (attempt && claim?.shownBy === attempt) {
          claim.shownBy = undefined
          dropIfEmpty(notificationId, claim)
        }
      }
    },
    /** A reservation that ends keeps only a banner some attempt actually showed. */
    release: (notificationId: string, owner: object): void => {
      const claim = claims.get(notificationId)
      if (claim?.owner === owner) {
        claim.owner = undefined
        dropIfEmpty(notificationId, claim)
      }
    },
    /** Already pending or shown, and one side is a displayed completion. */
    isDuplicate: (notificationId: string | undefined, displayed: boolean): boolean => {
      const claim = notificationId === undefined ? undefined : claims.get(notificationId)
      return claim !== undefined && (claim.displayed || displayed)
    }
  }
}
