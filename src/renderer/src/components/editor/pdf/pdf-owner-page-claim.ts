type PdfClaimClient = {
  claimPdfPageOpen?: (handle: string) => Promise<boolean>
  releasePdfPageClaim?: (handle: string) => Promise<void>
  finishPdfPageClaim?: (handle: string) => Promise<void>
}

export function createOwnedPdfPageClaim(handle: string, client: PdfClaimClient | undefined) {
  let current: Promise<boolean> | null = null
  let barrier: Promise<void> = Promise.resolve()
  return {
    claim: (): Promise<boolean> => {
      current ??= barrier
        .then(() => {
          if (
            !client?.claimPdfPageOpen ||
            !client.releasePdfPageClaim ||
            !client.finishPdfPageClaim
          ) {
            return false
          }
          return client.claimPdfPageOpen(handle)
        })
        .catch(() => false)
      return current
    },
    releaseClaim: (): void => {
      const pending = current
      current = null
      if (pending) {
        barrier = barrier
          .then(async () => {
            if (await pending) {
              await client?.releasePdfPageClaim?.(handle)
            }
          })
          .catch(() => {})
      }
    },
    finishClaim: (): void => {
      current = null
      void client?.finishPdfPageClaim?.(handle).catch(() => {})
    }
  }
}
