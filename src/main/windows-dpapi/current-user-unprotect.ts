import { loadWindowsSecurityAsync } from '../../shared/secure-storage/windows-security-addon'

/**
 * Decrypts a current-user DPAPI blob (no entropy) given as single-line base64. Resolves null when
 * DPAPI refuses the blob; rejects when the native addon is unavailable. Each call runs DPAPI again;
 * the addon load itself is cached for the session, as for every windows-security consumer.
 *
 * Uses the windows-security native addon (CryptUnprotectData). An earlier PowerShell Add-Type path
 * failed outright on Constrained Language Mode and locked-down corporate hosts (#18670).
 */
export async function unprotectWindowsDpapiCurrentUser(blobBase64: string): Promise<Buffer | null> {
  const loaded = await loadWindowsSecurityAsync()
  if ('error' in loaded) {
    throw new Error(`Windows DPAPI decryption unavailable: ${loaded.error}`)
  }
  const plaintext = loaded.addon.dpapiUnprotectData(Buffer.from(blobBase64, 'base64'))
  return plaintext === null ? null : Buffer.from(plaintext)
}

/** Shares one in-flight or successful result per latest blob; a settled null or rejection is retried. */
export function createLatestBlobDpapiUnprotect(): (blobBase64: string) => Promise<Buffer | null> {
  let latest: { blobBase64: string; result: Promise<Buffer | null> } | null = null
  return (blobBase64) => {
    if (latest?.blobBase64 !== blobBase64) {
      const entry = { blobBase64, result: unprotectWindowsDpapiCurrentUser(blobBase64) }
      void entry.result.then(
        (plaintext) => {
          // Why: a transient CryptUnprotectData refusal must not pin Cursor usage until restart.
          if (plaintext === null && latest === entry) {
            latest = null
          }
        },
        () => {
          if (latest === entry) {
            latest = null
          }
        }
      )
      latest = entry
    }
    return latest.result
  }
}
