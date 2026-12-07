import { attributeUsageEvent } from '../usage/worktree-attribution/usage-event-attribution'
import {
  createUsageWorktreeResolver,
  type UsageWorktreeResolver
} from '../usage/worktree-attribution/usage-worktree-resolver'
import type { UsageScanWorktreeRef } from '../usage/provider-lifecycle/usage-provider-contract'
import {
  copilotDatabaseFingerprint,
  getProcessedCopilotDatabaseInfo,
  isMissingFileError,
  listCopilotSessionStoreCandidates,
  type CopilotSessionStoreCandidate
} from './copilot-session-store-discovery'
import { copilotUsageAggregation } from './copilot-usage-aggregation'
import { readCopilotWslSessionStoreParsedEvents } from './copilot-usage-wsl-sqlite-isolated-read'
import { readCopilotSessionStoreParsedEventsFromDatabase } from './copilot-usage-wsl-sqlite-session-read'
import { isWslUncPath } from '../../shared/file-access/wsl-paths'
import type {
  CopilotUsageAttributedEvent,
  CopilotUsageParsedEvent,
  CopilotUsageDailyAggregate,
  CopilotUsagePersistedDatabase,
  CopilotUsageProcessedDatabase,
  CopilotUsageSession
} from './types'

const { finalizeSessions, mergeSessions, mergeDailyAggregates, sortDailyAggregates } =
  copilotUsageAggregation

export { COPILOT_SQLITE_BUSY_TIMEOUT_MS } from './copilot-usage-wsl-sqlite-session-read'

async function loadCopilotSessionStoreParsedEvents(
  dbPath: string
): Promise<CopilotUsageParsedEvent[]> {
  return isWslUncPath(dbPath)
    ? readCopilotWslSessionStoreParsedEvents(dbPath)
    : readCopilotSessionStoreParsedEventsFromDatabase(dbPath)
}

export async function parseCopilotUsageDatabase(
  dbPath: string,
  resolveWorktree: UsageWorktreeResolver,
  options: {
    /** Cross-database ownership; false defers the event to the store that already owns it. */
    claimEventKey?: (eventKey: string) => boolean
    processedDatabase?: CopilotUsageProcessedDatabase
  } = {}
): Promise<CopilotUsagePersistedDatabase> {
  const processedDatabase =
    options.processedDatabase ?? (await getProcessedCopilotDatabaseInfo(dbPath))
  const parsedEvents = await loadCopilotSessionStoreParsedEvents(dbPath)
  const events: CopilotUsageAttributedEvent[] = []
  const ownedEventKeys: string[] = []
  // Duplicate keys inside one store are a dedupe, not a deferral to another store.
  const seenEventKeys = new Set<string>()
  let hasDeferredClaims = false
  for (const parsed of parsedEvents) {
    // Stable event_ids dedupe across stores; row-id fallbacks stay local to this database.
    const ownershipKey = parsed.eventKey.startsWith('event:')
      ? parsed.eventKey
      : `db:${dbPath}:${parsed.eventKey}`
    if (seenEventKeys.has(ownershipKey)) {
      continue
    }
    seenEventKeys.add(ownershipKey)
    if (options.claimEventKey && !options.claimEventKey(ownershipKey)) {
      hasDeferredClaims = true
      continue
    }
    ownedEventKeys.push(ownershipKey)
    const attributed = attributeUsageEvent(parsed, resolveWorktree)
    if (attributed) {
      events.push(attributed)
    }
  }
  return {
    ...processedDatabase,
    ...copilotUsageAggregation.aggregate(events),
    ownedEventKeys,
    hasDeferredClaims
  }
}

function canReusePersistedDatabase(
  previous: CopilotUsagePersistedDatabase | undefined,
  current: CopilotUsageProcessedDatabase
): previous is CopilotUsagePersistedDatabase {
  return (
    previous !== undefined &&
    // A store that deferred events must reparse: their owner may have changed or vanished.
    previous.hasDeferredClaims === false &&
    copilotDatabaseFingerprint(previous) === copilotDatabaseFingerprint(current) &&
    Array.isArray(previous.sessions) &&
    Array.isArray(previous.dailyAggregates) &&
    Array.isArray(previous.ownedEventKeys)
  )
}

/** Host failures surface on lastScanError; WSL extras are logged and skipped so host data still shows. */
function handleStoreFailure(candidate: CopilotSessionStoreCandidate, error: unknown): void {
  if (candidate.origin === 'host') {
    throw error
  }
  console.warn('[copilot-usage] Skipping WSL session store:', candidate.path, error)
}

export async function scanCopilotUsageDatabases(
  worktrees: UsageScanWorktreeRef[],
  previousProcessedDatabases: CopilotUsagePersistedDatabase[],
  onFilesScanned?: (count: number) => void,
  environment: NodeJS.ProcessEnv = process.env,
  wslHomeDirs: readonly string[] = []
): Promise<{
  processedDatabases: CopilotUsagePersistedDatabase[]
  sessions: CopilotUsageSession[]
  dailyAggregates: CopilotUsageDailyAggregate[]
}> {
  const candidates = listCopilotSessionStoreCandidates(environment, wslHomeDirs)
  const previousByPath = new Map(
    previousProcessedDatabases.map((database) => [database.path, database])
  )

  const present: {
    candidate: CopilotSessionStoreCandidate
    info: CopilotUsageProcessedDatabase
  }[] = []
  for (const candidate of candidates) {
    try {
      present.push({ candidate, info: await getProcessedCopilotDatabaseInfo(candidate.path) })
    } catch (error) {
      // Only a missing store means "Copilot not used here"; EACCES and friends are real failures.
      if (!isMissingFileError(error)) {
        handleStoreFailure(candidate, error)
      }
    }
  }
  if (present.length === 0) {
    return { processedDatabases: [], sessions: [], dailyAggregates: [] }
  }

  const resolveWorktree = await createUsageWorktreeResolver(worktrees)
  const reusedByPath = new Map<string, CopilotUsagePersistedDatabase>()
  for (const { info } of present) {
    const previous = previousByPath.get(info.path)
    if (canReusePersistedDatabase(previous, info)) {
      reusedByPath.set(info.path, previous)
    }
  }

  // Reused stores keep their persisted ownership; parsed stores claim in candidate order.
  const eventOwnerByKey = new Map<string, string>()
  for (const [path, reused] of reusedByPath) {
    for (const eventKey of reused.ownedEventKeys) {
      if (!eventOwnerByKey.has(eventKey)) {
        eventOwnerByKey.set(eventKey, path)
      }
    }
  }

  const processedDatabases: CopilotUsagePersistedDatabase[] = []
  for (const { candidate, info } of present) {
    let processed = reusedByPath.get(info.path)
    if (!processed) {
      try {
        processed = await parseCopilotUsageDatabase(info.path, resolveWorktree, {
          processedDatabase: info,
          claimEventKey: (eventKey) => {
            const owner = eventOwnerByKey.get(eventKey)
            if (owner !== undefined && owner !== info.path) {
              return false
            }
            eventOwnerByKey.set(eventKey, info.path)
            return true
          }
        })
      } catch (error) {
        // Release claims from the failed parse so another WSL store can still count those events.
        for (const [eventKey, owner] of eventOwnerByKey) {
          if (owner === info.path) {
            eventOwnerByKey.delete(eventKey)
          }
        }
        handleStoreFailure(candidate, error)
        continue
      }
    }
    processedDatabases.push(processed)
    onFilesScanned?.(1)
  }

  const sessionsById = new Map<string, CopilotUsageSession>()
  const dailyByKey = new Map<string, CopilotUsageDailyAggregate>()
  for (const processed of processedDatabases) {
    mergeSessions(sessionsById, processed.sessions)
    mergeDailyAggregates(dailyByKey, processed.dailyAggregates)
  }

  return {
    processedDatabases,
    sessions: finalizeSessions(sessionsById),
    dailyAggregates: sortDailyAggregates(dailyByKey)
  }
}
