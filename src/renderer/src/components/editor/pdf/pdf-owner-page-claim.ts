type PdfClaimClient = {
  onPdfPageOpenRevoked?: (callback: (handle: string) => void) => () => void
  claimPdfPageOpen?: (handle: string) => Promise<boolean>
  releasePdfPageClaim?: (handle: string) => Promise<void>
  finishPdfPageClaim?: (handle: string) => Promise<void>
}

export function createOwnedPdfPageClaim(handle: string, client: PdfClaimClient | undefined) {
  let current: Promise<boolean> | null = null
  let barrier: Promise<void> = Promise.resolve()
  let unsubscribe: (() => void) | null = null
  let revoked = false
  const stop = (): void => {
    unsubscribe?.()
    unsubscribe = null
  }
  return {
    claim: (onRevoked: () => void): Promise<boolean> => {
      if (
        !client?.onPdfPageOpenRevoked ||
        !client.claimPdfPageOpen ||
        !client.releasePdfPageClaim ||
        !client.finishPdfPageClaim ||
        revoked
      ) {
        return Promise.resolve(false)
      }
      unsubscribe ??= client.onPdfPageOpenRevoked((notice) => {
        if (notice === handle) {
          revoked = true
          stop()
          onRevoked()
        }
      })
      current ??= barrier.then(() => client.claimPdfPageOpen?.(handle) ?? false).catch(() => false)
      return current.then((allowed) => allowed && !revoked)
    },
    isClaimValid: (): boolean => !revoked,
    releaseClaim: (): void => {
      stop()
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
      stop()
      current = null
      void client?.finishPdfPageClaim?.(handle).catch(() => {})
    }
  }
}
