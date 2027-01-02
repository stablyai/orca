import { independentAgentModelCatalog } from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import type { AgentModelCatalogEntry, AgentModelCatalogSuccess } from './agent-model-catalog-entry'
import {
  isPersistedAgentModelCatalogEntryFresh,
  withAgentModelCatalogVerification
} from './agent-model-catalog-hydration'
import { agentModelCatalogListingKey } from './agent-model-catalog-listing-key'
import { newestModelList } from './agent-model-catalog-models'
import { agentModelListingExpired } from './agent-model-catalog-verification'

/** What one listing proves: whether it finished, read the account, and is the account's own list. */
export type AgentModelListingReading = {
  agent: string
  settled: boolean
  accountKnown: boolean
  halfFinished: boolean
  offlineFallback: boolean
  startupFallback?: AgentModelCatalogEntry['startupFallback']
}

type SavedAgentModelCatalog = {
  previous: AgentModelCatalogEntry | undefined
  factsChanged: boolean
  stamp: string | undefined
  now: number
  ttlMs: number
}

const liveListWins = ({ discovered, live }: AgentModelCatalogEntry): boolean =>
  newestModelList(discovered, live) === live

export function agentModelCatalogFactsChanged(
  previous: AgentModelCatalogEntry | undefined,
  observed: AgentModelCatalogEntry
): boolean {
  if (previous === observed) {
    return false
  }
  return (
    !previous ||
    previous.unavailable !== observed.unavailable ||
    agentModelCatalogListingKey(previous) !== agentModelCatalogListingKey(observed) ||
    (observed.discovered?.listsEveryModel === true &&
      liveListWins(previous) !== liveListWins(observed))
  )
}

/** The admitted save this listing repeats, while it is still fresh for the same inputs. */
function repeatedFreshSave({
  previous,
  factsChanged,
  stamp,
  now,
  ttlMs
}: SavedAgentModelCatalog): AgentModelCatalogEntry | undefined {
  return !factsChanged &&
    previous?.inputStamp === stamp &&
    previous !== undefined &&
    !agentModelListingExpired(previous, now) &&
    isPersistedAgentModelCatalogEntryFresh(previous, now, ttlMs)
    ? previous
    : undefined
}

function verifiesAccountListing(
  success: AgentModelCatalogSuccess,
  { agent, settled, accountKnown, offlineFallback }: AgentModelListingReading
): boolean {
  const listedEnough = independentAgentModelCatalog(agent)
    ? success.complete === true
    : success.complete !== false
  return (
    settled &&
    accountKnown &&
    !offlineFallback &&
    success.canPersistVerification !== false &&
    !success.unavailable &&
    listedEnough
  )
}

function withDiscoveryVerification(
  observed: AgentModelCatalogEntry,
  success: AgentModelCatalogSuccess,
  reading: AgentModelListingReading,
  saved: SavedAgentModelCatalog
): AgentModelCatalogEntry {
  const { previous, stamp, now, ttlMs } = saved
  const lastVerifiedAt = repeatedFreshSave(saved)?.verifiedAt
  if (stamp !== undefined && verifiesAccountListing(success, reading)) {
    // Renew against the last admitted save, not the latest in-memory listing.
    const stillRecent = lastVerifiedAt !== undefined && now - lastVerifiedAt < ttlMs / 2
    return withAgentModelCatalogVerification(observed, stamp, stillRecent ? lastVerifiedAt : now)
  }
  if ((!reading.settled || reading.halfFinished) && observed === previous) {
    // Progress that changed nothing (an expired list mid re-list) must not wake its waiters.
    return observed
  }
  return !reading.settled && lastVerifiedAt !== undefined
    ? withAgentModelCatalogVerification(observed, stamp, lastVerifiedAt)
    : withAgentModelCatalogVerification(observed)
}

/** The observed entry with the input stamp and verification time this discovery earned or kept. */
export function verifiedDiscoveryEntry(
  observed: AgentModelCatalogEntry,
  success: AgentModelCatalogSuccess,
  reading: AgentModelListingReading,
  saved: SavedAgentModelCatalog
): AgentModelCatalogEntry {
  const entry = withDiscoveryVerification(observed, success, reading, saved)
  if (reading.startupFallback) {
    return { ...entry, inputStamp: saved.stamp, startupFallback: reading.startupFallback }
  }
  if (reading.agent !== 'claude' || entry.inputStamp) {
    return entry
  }
  // The stamp alone keeps the list; without `verifiedAt` a restart checks it again.
  const signedInStamp = success.complete && !success.unavailable ? saved.stamp : observed.inputStamp
  return signedInStamp ? { ...entry, inputStamp: signedInStamp } : entry
}
