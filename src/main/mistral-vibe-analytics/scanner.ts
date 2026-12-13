import { isDeepStrictEqual } from 'node:util'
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
import { mergeVibeObservation } from './ledger-observations'
import { readVibeRecoveryCopy, saveVibeRecoveryCopy } from './ledger-recovery-copy'
import { vibeUsageHash } from './live-usage-index'
import type SyncDatabase from '../sqlite/sync-database'
import type { VibeSessionRollup, MistralVibeUsageParsedEvent } from './types'

const VIBE_ROLLUP_VERSION = 5

export async function scanMistralVibeUsage(
  worktrees: UsageScanWorktreeRef[],
  homes: string[],
  onFilesScanned?: (n: number) => void,
  previousFiles: VibeSessionRollup[] = [],
  userData = getAppEnvironment().getPath('userData')
) {
  const corrupt = new Set<string>()
  for (;;) {
    const issues = new Map<string, string>()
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
  const resolver = await createUsageWorktreeResolver(worktrees)
  const previous = new Map(
    previousFiles
      .filter(
        (row) => row && typeof row.integrity === 'string' && row.integrity === rollupIntegrity(row)
      )
      .map((source) => [source.id, source])
  )
  const processedFiles: VibeSessionRollup[] = []
  const native = await readVibeSessionReadings(
    homes,
    onFilesScanned,
    userData,
    worktrees.map((worktree) => worktree.path),
    previous
  )
  const { readings, pricing } = native
  const opened: SyncDatabase[] = []
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const attribution = vibeUsageHash(JSON.stringify([worktrees, timeZone]))
  const unavailableDays = new Set<string>()
  const homeByKey = new Map(homes.map((home) => [vibeUsageHash(home), home]))
  let preserveSourceCache = false
  try {
    const scanSources = await openScanSources({
      homes,
      userData,
      attribution,
      pricing,
      previous,
      unresolved: native.unresolved,
      deniedHomes: native.deniedHomes,
      opened,
      corrupt,
      issues,
      onFilesScanned
    })
    const { sources, roster, retained } = scanSources
    preserveSourceCache = native.preserveSourceCache || scanSources.preserveSourceCache
    for (const id of new Set([...readings.keys(), ...sources.keys(), ...retained.keys()])) {
      const entries = sources.get(id) ?? []
      const fallback = retained.get(id)
      const saved = fallback?.cached
      const reading = readings.get(id)
      const recovery = new Map<string, MistralVibeUsageParsedEvent[]>()
      if (saved) {
        const readable = new Set(entries.map((entry) => entry.homeKey))
        for (const home of homes) {
          const key = vibeUsageHash(home)
          const revision = saved.recoverySources?.[key]
          if (revision && !readable.has(key)) {
            const events = await readVibeRecoveryCopy(userData, home, id, revision)
            if (events) {
              recovery.set(key, events)
            }
          }
        }
        if (
          !saved.ledgerHomes?.every((key) => readable.has(key) || recovery.has(key)) ||
          fallback.readingDenied
        ) {
          processedFiles.push(saved)
          if (saved.timeZone !== timeZone) {
            unavailableDays.add(id)
            issues.set(
              `session ${id}`,
              'daily breakdown unavailable until its usage source can be read in this timezone'
            )
          }
          continue
        }
      }
      const sourceKey = vibeUsageHash(
        JSON.stringify([
          VIBE_ROLLUP_VERSION,
          attribution,
          entries.map((entry) => entry.priceKey),
          [...recovery.keys()].map((key) => {
            const home = homeByKey.get(key)!
            return [home, ...pricing.get(home)!]
          })
        ])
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
          entries.map((source) => source.revision),
          [...recovery.keys()].map((key) => [key, saved!.recoverySources![key]])
        ])
      )
      const ownership = {
        ledgerHomes: [
          ...new Set([...entries.map((entry) => entry.homeKey), ...recovery.keys()])
        ].sort(),
        readingRoster: reading ? roster : undefined,
        readingHomes: native.readingHomes.get(id) ?? [],
        readingSources: native.readingSources.get(id),
        recoveryReading: undefined,
        timeZone
      }
      const cached = previous.get(id)
      if (
        cached?.fingerprint === fingerprint &&
        cached.mtimeMs !== -1 &&
        Array.isArray(cached.sessions) &&
        Array.isArray(cached.dailyAggregates)
      ) {
        const recoverySources = { ...cached.recoverySources }
        let recoveryChanged = false
        if (ownership.ledgerHomes.length > 1) {
          for (const { home, homeKey, db, revision } of entries) {
            if (recoverySources[homeKey] === revision) {
              continue
            }
            const rows = [...ledgerEventRows(home, db, id)].map(
              (row): MistralVibeUsageParsedEvent => JSON.parse(String(row.body))
            )
            try {
              await saveVibeRecoveryCopy(userData, home, id, revision, rows)
              recoverySources[homeKey] = revision
              recoveryChanged = true
            } catch {
              issues.set(home, 'shared-session recovery copy could not be saved')
            }
          }
        }
        if (
          !recoveryChanged &&
          cached.ledgerHomes &&
          cached.readingRoster === ownership.readingRoster &&
          isDeepStrictEqual(cached.readingSources, ownership.readingSources) &&
          JSON.stringify(cached.readingHomes) === JSON.stringify(ownership.readingHomes)
        ) {
          processedFiles.push(cached)
        } else {
          const row = { ...cached, ...ownership, ...(recoveryChanged ? { recoverySources } : {}) }
          processedFiles.push({ ...row, integrity: rollupIntegrity(row) })
        }
        continue
      }
      if (entries.length === 1 && !saved) {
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
      const addEvent = (event: MistralVibeUsageParsedEvent) => {
        const other = events.get(event.eventKey)
        events.set(event.eventKey, other ? mergeVibeObservation(other, event) : event)
      }
      for (const [key, rows] of recovery) {
        const home = homeByKey.get(key)!
        for (const event of rows) {
          event.rates = event.model ? (pricing.get(home)?.get(event.model) ?? null) : null
          addEvent(event)
        }
      }
      const recoverySources: Record<string, string> = {}
      for (const key of recovery.keys()) {
        recoverySources[key] = saved!.recoverySources![key]
      }
      for (const { home, homeKey, db, prices, revision } of entries) {
        const rows: MistralVibeUsageParsedEvent[] = []
        for (const row of ledgerEventRows(home, db, id)) {
          const event: MistralVibeUsageParsedEvent = JSON.parse(String(row.body))
          event.rates = event.model ? (prices.get(event.model) ?? null) : null
          rows.push(event)
          addEvent(event)
        }
        if (ownership.ledgerHomes.length > 1) {
          try {
            await saveVibeRecoveryCopy(userData, home, id, revision, rows)
            recoverySources[homeKey] = revision
          } catch {
            issues.set(home, 'shared-session recovery copy could not be saved')
          }
        }
      }
      const rollup = aggregateVibeSession(reading, [...events.values()], resolver)
      const row = {
        id,
        fingerprint,
        ...rollup,
        ...ownership,
        ...(ownership.ledgerHomes.length > 1 ? { recoverySources } : {})
      }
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
    ...mergeVibeRollups(
      processedFiles.map((row) =>
        unavailableDays.has(row.id) ? { ...row, dailyAggregates: [] } : row
      )
    )
  }
}
