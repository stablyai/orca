import { browserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import type {
  BrowserCookieImportResult,
  BrowserCookieImportSummary
} from '../../../../shared/browser/workspaces/browser-workspace-types'
import { summarizePartitionSkips } from '../browser-cookie-partition-summary'
import { cookieImportTarget } from '../storage/browser-cookie-session-target'
import { writeImportedCookies, type SourceCookieToWrite } from '../browser-cookie-import-write'
import { deriveUrl } from '../sources/browser-cookie-validation'
import { diag } from '../browser-cookie-import-diagnostics'
import type { ChromiumImportContext } from './import-context'

export async function finalizeChromiumCookieImport(
  context: ChromiumImportContext,
  targetPartition: string,
  shouldContinue?: () => boolean,
  signal?: AbortSignal
): Promise<BrowserCookieImportResult> {
  if (signal?.aborted || (shouldContinue && !shouldContinue())) {
    return signal?.aborted
      ? { ok: false, reason: 'Import was canceled.' }
      : browserCookieImportFailure('noRefreshSource')
  }
  if (context.decryptedCookies.length === 0) {
    const zeroPathWarning = context.undecryptableWarning
    return {
      ok: true,
      profileId: '',
      summary: {
        totalCookies: context.sourceRows.length,
        importedCookies: 0,
        skippedCookies:
          context.skipped + context.integritySkipped + context.nonTransplantableSkipped,
        ...(context.googleCookiesSkipped > 0
          ? { googleCookiesSkipped: context.googleCookiesSkipped }
          : {}),
        ...summarizePartitionSkips(context.nativePlan.skips),
        domains: [],
        // An undecryptable profile must not appear to be a successful empty import.
        ...(zeroPathWarning ? { warning: zeroPathWarning } : {})
      }
    }
  }

  let concurrentChanges = 0
  const cookieClearStore = await cookieImportTarget(
    targetPartition,
    context.targetSession
  ).openWriteStore({
    signal,
    canWrite: shouldContinue
  })
  try {
    const writable: SourceCookieToWrite[] = []
    const protectedSlots = [...context.protectedSlots]
    for (const cookie of context.decryptedCookies) {
      const url = deriveUrl(cookie.domain, cookie.secure)
      if (!url) {
        context.memoryFailed++
        protectedSlots.push({
          name: cookie.name,
          domain: cookie.domain,
          path: cookie.path,
          partition: cookie.partition
        })
        continue
      }
      writable.push({ ...cookie, url })
    }
    // Rejections leave other coordinates available for the remaining live writes.
    const phase = await writeImportedCookies(cookieClearStore, writable, {
      log: diag,
      changes: context.options.changes,
      refreshSites: context.options.refreshSites,
      protectedSlots,
      shouldContinue
    })
    if (phase.aborted) {
      return signal?.aborted
        ? { ok: false, reason: 'Import was canceled.' }
        : browserCookieImportFailure('noRefreshSource')
    }
    context.memoryLoaded = phase.importedCount
    context.domainSet = phase.domains
    context.memoryFailed += phase.writeRejected
    concurrentChanges = phase.concurrentChanges
    context.skipped += phase.expired + phase.slotCollisions + concurrentChanges
  } finally {
    cookieClearStore.dispose()
  }

  diag(
    `  memory load: ${context.memoryLoaded} OK, ${context.memoryFailed} failed, ${context.partitionSkipped} partition-unreadable`
  )

  const summary: BrowserCookieImportSummary = {
    totalCookies: context.sourceRows.length,
    importedCookies: context.memoryLoaded,
    skippedCookies:
      context.skipped +
      context.integritySkipped +
      context.nonTransplantableSkipped +
      context.memoryFailed,
    ...(concurrentChanges > 0 ? { concurrentChangeSkippedCookies: concurrentChanges } : {}),
    ...(context.memoryFailed > 0 ? { writeRejectedCookies: context.memoryFailed } : {}),
    ...(context.googleCookiesSkipped > 0
      ? { googleCookiesSkipped: context.googleCookiesSkipped }
      : {}),
    ...summarizePartitionSkips(context.nativePlan.skips),
    domains: [...context.domainSet].sort(),
    ...(context.undecryptableWarning ? { warning: context.undecryptableWarning } : {})
  }
  return { ok: true, profileId: '', summary }
}
