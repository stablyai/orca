import {
  WSL_MOVE_BROWSER_COOKIES_STORE_ID,
  type WslMoveBrowserCookieCopy
} from '../../../../shared/wsl-move/wsl-move-browser-cookie-copy'
import type { WslMoveCutover } from '../../../../shared/wsl-move/wsl-move-cutover'
import {
  listWslMoveCutovers,
  writeWslMoveCutover
} from '../cutover-recovery/wsl-move-cutover-journal'

/** A failed flush retries writes, but a clear has already settled the skipped profiles. */
export function readCopyLedger(userDataPath: string, cutover: Readonly<WslMoveCutover>) {
  const alreadyCopied = new Set<string>()
  const googleExcludedProfileIds = new Set<string>()
  const skippedProfileIds = new Set<string>()
  for (const entry of listWslMoveCutovers(userDataPath)) {
    const record = entry.browserCookieCopy
    if (entry.destinationEnvironmentId !== cutover.destinationEnvironmentId || !record) {
      continue
    }
    if (entry.migrationId === cutover.migrationId) {
      for (const id of record.googleExcludedProfileIds ?? []) {
        googleExcludedProfileIds.add(id)
      }
      for (const id of record.skippedProfileIds ?? []) {
        skippedProfileIds.add(id)
      }
    } else if (
      record.outcome === 'copied' &&
      entry.rewrittenStores.includes(WSL_MOVE_BROWSER_COOKIES_STORE_ID)
    ) {
      const settled =
        record.settledPartitions ?? record.profiles.map((profile) => profile.destinationPartition)
      for (const partition of settled) {
        alreadyCopied.add(partition)
      }
    }
  }
  return { alreadyCopied, skippedProfileIds, googleExcludedProfileIds }
}

export function skipPendingWslMoveBrowserCookieCopies(
  userDataPath: string,
  environmentId: string,
  profileId: string,
  scope: 'all' | 'google' = 'all'
): void {
  const key = scope === 'google' ? 'googleExcludedProfileIds' : 'skippedProfileIds'
  for (const entry of listWslMoveCutovers(userDataPath)) {
    if (
      entry.destinationEnvironmentId !== environmentId ||
      entry.phase === 'retained' ||
      entry.phase === 'client-rewritten' ||
      entry.rewrittenStores.includes(WSL_MOVE_BROWSER_COOKIES_STORE_ID) ||
      entry.browserCookieCopy?.[key]?.includes(profileId)
    ) {
      continue
    }
    const outcome = entry.browserCookieCopy ?? { outcome: 'copied', profiles: [] }
    writeWslMoveCutover(userDataPath, {
      ...entry,
      browserCookieCopy: { ...outcome, [key]: [profileId] },
      updatedAt: new Date().toISOString()
    })
  }
}

/** Written before the ledger entry, from a fresh read, so the driver's append keeps it. */
export function recordOutcome(
  userDataPath: string,
  migrationId: string,
  browserCookieCopy: WslMoveBrowserCookieCopy
): void {
  const current = listWslMoveCutovers(userDataPath).find(
    (entry) => entry.migrationId === migrationId
  )
  if (current?.phase !== 'destination-committed') {
    throw new Error('wsl_move_record_missing')
  }
  if (current.rewrittenStores.includes(WSL_MOVE_BROWSER_COOKIES_STORE_ID)) {
    return
  }
  writeWslMoveCutover(userDataPath, {
    ...current,
    browserCookieCopy,
    updatedAt: new Date().toISOString()
  })
}
