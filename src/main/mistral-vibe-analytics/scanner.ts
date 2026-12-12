import {
  CorruptVibeLedger,
  ledgerEventRows,
  openScanSources,
  readLedger,
  rollupIntegrity
} from './ledger-scan-recovery'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { createUsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import type { UsageScanWorktreeRef } from '../usage/provider-lifecycle/usage-provider-contract'
import { readVibeSessionReadings } from './session-readings'
import { aggregateVibeSession, mergeVibeRollups } from './session-rollup'
import { incrementalVibeRollup } from './incremental-rollup'
import { commonVibeRates } from './model-pricing'
import { vibeUsageHash } from './live-usage-index'
import type SyncDatabase from '../sqlite/sync-database'
import type { VibeSessionRollup, MistralVibeUsageParsedEvent } from './types'

export async function scanMistralVibeUsage(
  worktrees: UsageScanWorktreeRef[],
  homes: string[],
  onFilesScanned?: (n: number) => void,
  previousFiles: VibeSessionRollup[] = [],
  userData = getAppEnvironment().getPath('userData')
) {
  const corrupt = new Set<string>()
  const issues = new Map<string, string>()
  for (;;) {
    try {
      return await scanReadableHomes(
        worktrees,
        homes,
        onFilesScanned,
        previousFiles,
        userData,
        corrupt,
        issues
      )
    } catch (error) {
      // A damaged leaf page may first surface after reading the session index.
      if (!(error instanceof CorruptVibeLedger) || corrupt.has(error.home)) {
        throw error
      }
      corrupt.add(error.home)
      issues.set(error.home, 'usage database is corrupt')
    }
  }
}

async function scanReadableHomes(
  worktrees: UsageScanWorktreeRef[],
  homes: string[],
  onFilesScanned: ((n: number) => void) | undefined,
  previousFiles: VibeSessionRollup[],
  userData: string,
  corrupt: Set<string>,
  issues: Map<string, string>
) {
  const { readings, pricing } = await readVibeSessionReadings(homes, onFilesScanned, userData)
  const resolver = await createUsageWorktreeResolver(worktrees)
  const previous = new Map(
    previousFiles
      .filter(
        (row) => row && typeof row.integrity === 'string' && row.integrity === rollupIntegrity(row)
      )
      .map((source) => [source.id, source])
  )
  const processedFiles: VibeSessionRollup[] = []
  const opened: SyncDatabase[] = []
  const attribution = vibeUsageHash(
    JSON.stringify([worktrees, Intl.DateTimeFormat().resolvedOptions().timeZone])
  )
  let preserveSourceCache = false
  try {
    const scanSources = await openScanSources({
      homes,
      userData,
      attribution,
      pricing,
      previous,
      opened,
      corrupt,
      issues,
      onFilesScanned
    })
    const { sources, roster, retained } = scanSources
    preserveSourceCache = scanSources.preserveSourceCache
    processedFiles.push(...retained.values())
    for (const id of new Set([...readings.keys(), ...sources.keys()])) {
      if (retained.has(id)) {
        continue
      }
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
      const ownership = {
        ledgerHomes: entries.map((entry) => entry.homeKey),
        readingRoster: reading ? roster : undefined
      }
      const cached = previous.get(id)
      if (
        cached?.fingerprint === fingerprint &&
        cached.mtimeMs !== -1 &&
        Array.isArray(cached.sessions) &&
        Array.isArray(cached.dailyAggregates)
      ) {
        if (cached.ledgerHomes && cached.readingRoster === ownership.readingRoster) {
          processedFiles.push(cached)
        } else {
          const row = { ...cached, ...ownership }
          processedFiles.push({ ...row, integrity: rollupIntegrity(row) })
        }
        continue
      }
      if (entries.length === 1) {
        const tail = readLedger(entries[0].home, () =>
          incrementalVibeRollup(
            entries[0].db,
            id,
            sourceKey,
            reading,
            cached,
            resolver,
            entries[0].prices
          )
        )
        if (tail) {
          const row = { id, fingerprint, ...tail, ...ownership }
          processedFiles.push({ ...row, integrity: rollupIntegrity(row) })
          onFilesScanned?.(1)
          continue
        }
      }
      const events = new Map<string, MistralVibeUsageParsedEvent>()
      for (const { home, db, prices } of entries) {
        for (const row of ledgerEventRows(home, db, id)) {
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
      const row = { id, fingerprint, ...rollup, ...ownership }
      processedFiles.push({ ...row, integrity: rollupIntegrity(row) })
      onFilesScanned?.(1)
    }
  } finally {
    for (const db of opened) {
      try {
        if (db.isTransaction) {
          db.exec('ROLLBACK')
        }
      } finally {
        db.close()
      }
    }
  }
  return {
    preserveSourceCache,
    scanWarning: issues.size
      ? [...issues].map(([home, reason]) => `Mistral Vibe: ${home}: ${reason}.`).join(' ')
      : null,
    processedFiles,
    ledgerChanged:
      processedFiles.length !== previousFiles.length ||
      processedFiles.some((row) => previous.get(row.id) !== row),
    ...mergeVibeRollups(processedFiles)
  }
}
