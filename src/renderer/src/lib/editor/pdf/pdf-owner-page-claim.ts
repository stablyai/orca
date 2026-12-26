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
  let revocationCallback: (() => void) | null = null
  const stop = (): void => {
    unsubscribe?.()
    unsubscribe = null
    revocationCallback = null
  }
  return {
    watchRevocation: (onRevoked: () => void): void => {
      revocationCallback = onRevoked
      if (revoked) {
        revocationCallback = null
        onRevoked()
        return
      }
      unsubscribe ??=
        client?.onPdfPageOpenRevoked?.((notice) => {
          if (notice === handle) {
            revoked = true
            const callback = revocationCallback
            stop()
            callback?.()
          }
        }) ?? null
    },
    claim: (): Promise<boolean> => {
      if (
        !client?.onPdfPageOpenRevoked ||
        !client.claimPdfPageOpen ||
        !client.releasePdfPageClaim ||
        !client.finishPdfPageClaim ||
        revoked
      ) {
        return Promise.resolve(false)
      }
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
