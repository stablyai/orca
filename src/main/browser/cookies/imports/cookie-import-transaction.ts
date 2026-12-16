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
    // The route owner publishes its own badge and then notifies the affected host.
    if (!result.ok || !admission.targetProfileId) {
      return result
    }
    const { importedCookies, refresh } = result.summary
    if (importedCookies > 0 && (!refresh || refresh.refreshedSites.length > 0)) {
      browserSessionRegistry.updateProfileSource(admission.targetProfileId, {
        ...badge,
        importedAt: Date.now()
      })
    } else if (refresh?.recordRevision) {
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
