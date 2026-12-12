import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { createUsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import type { UsageScanWorktreeRef } from '../usage/provider-lifecycle/usage-provider-contract'
import { readVibeSessionReadings } from './session-readings'
import { aggregateVibeSession, mergeVibeRollups } from './session-rollup'
import { incrementalVibeRollup } from './incremental-rollup'
import { openLedgerForScan } from './legacy-ledger-import'
import { commonVibeRates, type VibeRates } from './model-pricing'
import { vibeUsageHash } from './live-usage-index'
import type SyncDatabase from '../sqlite/sync-database'
import type { VibeSessionRollup, MistralVibeUsageParsedEvent } from './types'

function integrity(row: Omit<VibeSessionRollup, 'integrity'>) {
  return vibeUsageHash(
    JSON.stringify([row.id, row.fingerprint, row.sessions, row.dailyAggregates, row.cursor])
  )
}

export async function scanMistralVibeUsage(
  worktrees: UsageScanWorktreeRef[],
  homes: string[],
  onFilesScanned?: (n: number) => void,
  previousFiles: VibeSessionRollup[] = [],
  userData = getAppEnvironment().getPath('userData')
) {
  const { readings, pricing } = await readVibeSessionReadings(homes, onFilesScanned, userData)
  const resolver = await createUsageWorktreeResolver(worktrees)
  const previous = new Map(
    previousFiles
      .filter((row) => row && typeof row.integrity === 'string' && row.integrity === integrity(row))
      .map((source) => [source.id, source])
  )
  const processedFiles: VibeSessionRollup[] = []
  const opened: SyncDatabase[] = []
  const sources = new Map<
    string,
    {
      db: SyncDatabase
      revision: string
      prices: Map<string, VibeRates | null>
      priceKey: string
    }[]
  >()
  const attribution = vibeUsageHash(
    JSON.stringify([worktrees, Intl.DateTimeFormat().resolvedOptions().timeZone])
  )
  try {
    for (const home of [...new Set(homes)].sort()) {
      const db = await openLedgerForScan(userData, home, onFilesScanned)
      if (!db) {
        continue
      }
      opened.push(db)
      const prices = pricing.get(home)!
      const priceKey = vibeUsageHash(JSON.stringify([home, ...prices]))
      for (const row of db.prepare('SELECT id,revision FROM sessions').iterate()) {
        const id = String(row.id)
        const entries = sources.get(id) ?? []
        entries.push({ db, revision: String(row.revision), prices, priceKey })
        sources.set(id, entries)
      }
    }
    for (const id of new Set([...readings.keys(), ...sources.keys()])) {
      const reading = readings.get(id)
      const entries = sources.get(id) ?? []
      const sourceKey = vibeUsageHash(
        JSON.stringify([attribution, entries.map((entry) => entry.priceKey)])
      )
      const fingerprint = vibeUsageHash(
        JSON.stringify([
          sourceKey,
          reading && [
            reading.startedAt,
            reading.turns,
            reading.event.timestamp,
            reading.event.cwd,
            reading.event.model,
            reading.event.inputTokens,
            reading.event.cachedInputTokens,
            reading.event.outputTokens,
            reading.event.rates
          ],
          entries.map((source) => source.revision)
        ])
      )
      const cached = previous.get(id)
      if (
        cached?.fingerprint === fingerprint &&
        cached.mtimeMs !== -1 &&
        Array.isArray(cached.sessions) &&
        Array.isArray(cached.dailyAggregates)
      ) {
        processedFiles.push(cached)
        continue
      }
      if (entries.length === 1) {
        const tail = incrementalVibeRollup(
          entries[0].db,
          id,
          sourceKey,
          reading,
          cached,
          resolver,
          entries[0].prices
        )
        if (tail) {
          const row = { id, fingerprint, ...tail }
          processedFiles.push({ ...row, integrity: integrity(row) })
          onFilesScanned?.(1)
          continue
        }
      }
      const events = new Map<string, MistralVibeUsageParsedEvent>()
      for (const { db, prices } of entries) {
        for (const row of db
          .prepare(
            'SELECT body FROM legacy WHERE session_id=? UNION ALL SELECT body FROM events WHERE session_id=?'
          )
          .iterate(id, id)) {
          const event: MistralVibeUsageParsedEvent = JSON.parse(String(row.body))
          event.rates = event.model ? (prices.get(event.model) ?? null) : null
          const other = events.get(event.eventKey)
          if (other) {
            const rates =
              other.model === event.model ? commonVibeRates(other.rates, event.rates) : null
            const selected = event.timestamp < other.timestamp ? event : other
            selected.rates = rates
            events.set(event.eventKey, selected)
          } else {
            events.set(event.eventKey, event)
          }
        }
      }
      const rollup = aggregateVibeSession(reading, [...events.values()], resolver)
      const row = { id, fingerprint, ...rollup }
      processedFiles.push({ ...row, integrity: integrity(row) })
      onFilesScanned?.(1)
    }
  } finally {
    for (const db of opened) {
      try {
        db.exec('ROLLBACK')
      } finally {
        db.close()
      }
    }
  }
  return {
    processedFiles,
    ledgerChanged:
      processedFiles.length !== previousFiles.length ||
      processedFiles.some((row) => previous.get(row.id) !== row),
    ...mergeVibeRollups(processedFiles)
  }
}
