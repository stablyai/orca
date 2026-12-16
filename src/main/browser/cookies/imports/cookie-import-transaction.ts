import type {
  BrowserCookieImportResult,
  BrowserSessionProfileSource
} from '../../../../shared/browser/workspaces/browser-workspace-types'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import type { CookieImportAdmission } from './browser-cookie-import-admission'

const pending = new Map<string, Promise<void>>()

// Snapshot saves take the mutation lock themselves. Order imports through publication without holding it.
export async function runCookieImportTransaction(
  partition: string,
  admission: Extract<CookieImportAdmission, { ok: true }>,
  badge: Omit<BrowserSessionProfileSource, 'importedAt'>,
  run: () => Promise<BrowserCookieImportResult>
): Promise<BrowserCookieImportResult> {
  const previous = pending.get(partition)
  const { promise, resolve } = Promise.withResolvers<void>()
  pending.set(partition, promise)
  try {
    await previous
    const result = admission.revalidate() ?? (await run())
    const invalid = admission.revalidate()
    if (invalid) {
      return invalid
    }
    if (
      admission.targetProfileId &&
      result.ok &&
      result.summary.importedCookies > 0 &&
      (result.summary.refresh?.refreshedSites.length ?? 1) > 0
    ) {
      browserSessionRegistry.updateProfileSource(admission.targetProfileId, {
        ...badge,
        importedAt: Date.now()
      })
    } else if (result.ok && result.summary.refresh?.recordRevision) {
      // Publishing a revision invalidates open refresh controls even when the badge stays put.
      browserSessionRegistry.onProfilesChanged?.()
    }
    return result
  } finally {
    if (pending.get(partition) === promise) {
      pending.delete(partition)
    }
    resolve()
  }
}
