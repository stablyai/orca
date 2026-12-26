import { openLedgerForScan } from './legacy-ledger-import'
import type { VibeRates } from './model-pricing'
import { isSqliteCorruption } from '../../sqlite/sqlite-read-failure'
import type SyncDatabase from '../../sqlite/sync-database'
import { vibeUsageHash } from './live-usage-index'
import type { VibeSessionRollup } from './types'
import { isVibeSourceAccessDenied } from '../../native-chat/transcript-history/mistral-vibe/vibe-stored-session-error'
import { VibeLedgerAccessError } from './ledger-write-error'

export class CorruptVibeLedger extends Error {
  constructor(
    readonly home: string,
    cause: unknown
  ) {
    super('The Mistral Vibe usage database is corrupt.', { cause })
  }
}

export function readLedger<T>(home: string, read: () => T): T {
  try {
    return read()
  } catch (error) {
    if (isSqliteCorruption(error)) {
      throw new CorruptVibeLedger(home, error)
    }
    throw error
  }
}

export function* ledgerEventRows(home: string, db: SyncDatabase, id: string) {
  try {
    yield* db
      .prepare(
        'SELECT body FROM legacy WHERE session_id=? UNION ALL SELECT body FROM events WHERE session_id=?'
      )
      .iterate(id, id)
  } catch (error) {
    if (isSqliteCorruption(error)) {
      throw new CorruptVibeLedger(home, error)
    }
    throw error
  }
}

export function rollupIntegrity(row: Omit<VibeSessionRollup, 'integrity'>) {
  const values: unknown[] = [row.id, row.fingerprint, row.sessions, row.dailyAggregates, row.cursor]
  if (row.ledgerHomes) {
    values.push(row.ledgerHomes, row.readingRoster)
  }
  if (row.timeZone !== undefined) {
    values.push(row.timeZone, row.readingHomes, row.recoverySources, row.recoveryReading)
  }
  if (row.readingSources) {
    values.push(row.readingSources)
  }
  return vibeUsageHash(JSON.stringify(values))
}

export async function openScanSources({
  homes,
  userData,
  attribution,
  pricing,
  previous,
  unresolved,
  deniedHomes,
  opened,
  corrupt,
  issues,
  onFilesScanned
}: {
  homes: string[]
  userData: string
  attribution: string
  pricing: Map<string, Map<string, VibeRates | null>>
  previous: Map<string, VibeSessionRollup>
  unresolved: Set<string>
  deniedHomes: Set<string>
  opened: SyncDatabase[]
  corrupt: Set<string>
  issues: Map<string, string>
  onFilesScanned?: (n: number) => void
}) {
  const sources = new Map<
    string,
    {
      home: string
      homeKey: string
      db: SyncDatabase
      revision: string
      prices: Map<string, VibeRates | null>
      priceKey: string
    }[]
  >()
  const selectedHomes = [...new Set(homes)].sort()
  const homeKeys = new Set(selectedHomes.map(vibeUsageHash))
  const roster = vibeUsageHash(JSON.stringify([...homeKeys]))
  const failedKeys = new Set<string>()
  const oldCursorSources = new Set<string>()
  for (const home of selectedHomes) {
    const prices = pricing.get(home)!
    const priceKey = vibeUsageHash(JSON.stringify([home, ...prices]))
    const homeKey = vibeUsageHash(home)
    try {
      if (!corrupt.has(home)) {
        const db = await openLedgerForScan(userData, home, onFilesScanned, () => {
          issues.set(home, 'legacy usage files are temporarily unavailable')
        })
        if (!db) {
          if (issues.has(home)) {
            failedKeys.add(homeKey)
            oldCursorSources.add(vibeUsageHash(JSON.stringify([attribution, [priceKey]])))
          }
          continue
        }
        opened.push(db)
        readLedger(home, () => {
          for (const row of db.prepare('SELECT id,revision FROM sessions').iterate()) {
            const id = String(row.id)
            const entries = sources.get(id) ?? []
            entries.push({ db, home, homeKey, revision: String(row.revision), prices, priceKey })
            sources.set(id, entries)
          }
        })
        continue
      }
    } catch (error) {
      if (isVibeSourceAccessDenied(error) || error instanceof VibeLedgerAccessError) {
        issues.set(home, 'usage database is temporarily inaccessible')
        failedKeys.add(homeKey)
        oldCursorSources.add(vibeUsageHash(JSON.stringify([attribution, [priceKey]])))
        continue
      }
      if (!isSqliteCorruption(error)) {
        throw error
      }
      corrupt.add(home)
    }
    issues.set(home, 'usage database is corrupt')
    failedKeys.add(homeKey)
    oldCursorSources.add(vibeUsageHash(JSON.stringify([attribution, [priceKey]])))
  }
  const retained = new Map<string, { cached: VibeSessionRollup; readingDenied: boolean }>()
  for (const home of deniedHomes) {
    if (!issues.has(home)) {
      issues.set(home, 'saved sessions are temporarily inaccessible')
    }
  }
  let preserveSourceCache = false
  if (failedKeys.size || unresolved.size) {
    for (const cached of previous.values()) {
      const readingDenied = unresolved.has(cached.id)
      // An older single-ledger cursor can still prove ownership without retaining deleted accounts.
      if (
        cached.ledgerHomes
          ? (readingDenied || cached.ledgerHomes.some((key) => failedKeys.has(key))) &&
            cached.ledgerHomes.every((key) => homeKeys.has(key)) &&
            (cached.readingHomes
              ? cached.readingHomes.every((key) => homeKeys.has(key))
              : !cached.readingRoster ||
                cached.readingRoster === roster ||
                cached.readingRoster === vibeUsageHash(JSON.stringify(cached.ledgerHomes)))
          : cached.cursor && oldCursorSources.has(cached.cursor.source)
      ) {
        const selected = cached.readingSources?.filter((source) => homeKeys.has(source.home))
        if (selected?.length !== cached.readingSources?.length) {
          const pruned = { ...cached, readingSources: selected }
          retained.set(cached.id, {
            cached: { ...pruned, integrity: rollupIntegrity(pruned) },
            readingDenied
          })
        } else {
          retained.set(cached.id, { cached, readingDenied })
        }
      } else if (!cached.ledgerHomes) {
        // Old merged rows lack proof of account ownership. Keep the prior cache for recovery.
        preserveSourceCache = true
      }
    }
  }
  return { sources, roster, retained, preserveSourceCache }
}
