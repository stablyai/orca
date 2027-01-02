import { publishTerminalProviderCapabilityChange } from './terminal-provider-capability-revision'
import {
  pruneTerminalProviderGoneSessions,
  terminalProviderSessionIsGone
} from './terminal-provider-gone-sessions'

type SnapshotCapability = { id: string; authoritative: boolean | null }
type SnapshotCapabilityResolver = (ids: string[]) => Promise<SnapshotCapability[]>
const authoritativeSnapshotByPtyId = new Map<string, boolean>()
const unknownCapabilityRetryAtByPtyId = new Map<string, number>()
const unknownCapabilityAttemptsByPtyId = new Map<string, number>()
export const UNKNOWN_CAPABILITY_RETRY_MS = 1_000
export const UNKNOWN_CAPABILITY_MAX_RETRY_MS = 30_000
/** 1/2/4/8/16/30/30 s — ~91 s of daemon-startup grace, then a slow re-ask. */
export const UNKNOWN_CAPABILITY_MAX_ATTEMPTS = 8
// Unknown stays mounted but re-askable; permanent settlement would prevent force-parking even after daemon recovery.
const SETTLED_UNKNOWN_REASK_MS = 5 * 60_000
const CAPABILITY_RESOLUTION_TIMEOUT_MS = 1_000
const CAPABILITY_BATCH_SIZE = 512
let lastSynchronizedLivePtyIds: readonly string[] | null = null
let lastSynchronizedLivePtyIdSet: ReadonlySet<string> = new Set()
let capabilityEpoch = 0
let earliestUnknownCapabilityRetryAtMs = Number.POSITIVE_INFINITY
let synchronizationGeneration = 0

function refreshEarliestUnknownCapabilityRetry(): void {
  earliestUnknownCapabilityRetryAtMs = Number.POSITIVE_INFINITY
  for (const retryAtMs of unknownCapabilityRetryAtByPtyId.values()) {
    earliestUnknownCapabilityRetryAtMs = Math.min(earliestUnknownCapabilityRetryAtMs, retryAtMs)
  }
}

// Unknown routes decay to slow re-asks, never permanent lifetime eviction exemptions.
function backOffUnknownCapability(ptyId: string, nowMs: number): void {
  // A revived re-ask may have answered while this request was out; an answered id must not wait on a deadline.
  if (authoritativeSnapshotByPtyId.has(ptyId)) {
    return
  }
  const attempts = Math.min(
    (unknownCapabilityAttemptsByPtyId.get(ptyId) ?? 0) + 1,
    UNKNOWN_CAPABILITY_MAX_ATTEMPTS
  )
  unknownCapabilityAttemptsByPtyId.set(ptyId, attempts)
  unknownCapabilityRetryAtByPtyId.set(
    ptyId,
    nowMs +
      (attempts >= UNKNOWN_CAPABILITY_MAX_ATTEMPTS
        ? SETTLED_UNKNOWN_REASK_MS
        : Math.min(
            UNKNOWN_CAPABILITY_RETRY_MS * 2 ** (attempts - 1),
            UNKNOWN_CAPABILITY_MAX_RETRY_MS
          ))
  )
}

function forgetUnknownCapabilityRetry(ptyId: string): void {
  unknownCapabilityRetryAtByPtyId.delete(ptyId)
  unknownCapabilityAttemptsByPtyId.delete(ptyId)
}

function unknownCapabilityRetryDelayMs(nowMs: number): number | null {
  return earliestUnknownCapabilityRetryAtMs === Number.POSITIVE_INFINITY
    ? null
    : Math.max(0, earliestUnknownCapabilityRetryAtMs - nowMs)
}

export async function resolveSnapshotCapabilityBatch(
  resolve: SnapshotCapabilityResolver,
  batch: string[]
): Promise<SnapshotCapability[] | null> {
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      resolve(batch),
      new Promise<null>((resolveTimeout) => {
        timeout = setTimeout(() => resolveTimeout(null), CAPABILITY_RESOLUTION_TIMEOUT_MS)
      })
    ])
  } finally {
    clearTimeout(timeout)
  }
}

function publishChangedCapabilities(changedPtyIds: ReadonlySet<string>): void {
  if (changedPtyIds.size > 0) {
    publishTerminalProviderCapabilityChange(changedPtyIds)
  }
}

/** Forgets what is known about closed terminals; returns those that had an authoritative snapshot. */
function forgetClosedPtys(live: ReadonlySet<string>): Set<string> {
  const changedPtyIds = new Set<string>()
  for (const [cachedId, authoritative] of authoritativeSnapshotByPtyId) {
    if (!live.has(cachedId)) {
      if (authoritative) {
        changedPtyIds.add(cachedId)
      }
      authoritativeSnapshotByPtyId.delete(cachedId)
    }
  }
  pruneTerminalProviderGoneSessions(live)
  for (const pendingId of unknownCapabilityRetryAtByPtyId.keys()) {
    if (!live.has(pendingId) || authoritativeSnapshotByPtyId.has(pendingId)) {
      forgetUnknownCapabilityRetry(pendingId)
    }
  }
  return changedPtyIds
}

function capabilityIsDue(ptyId: string, nowMs: number): boolean {
  return (
    !authoritativeSnapshotByPtyId.has(ptyId) &&
    (unknownCapabilityRetryAtByPtyId.get(ptyId) ?? 0) <= nowMs
  )
}

/** Stores one batch of answers and adds each id whose support changed to `changedPtyIds`. */
function recordCapabilityAnswers(
  batch: readonly string[],
  answers: readonly SnapshotCapability[],
  nowMs: number,
  changedPtyIds: Set<string>
): void {
  const answerById = new Map(answers.map((entry) => [entry.id, entry.authoritative]))
  for (const id of batch) {
    const authoritative = answerById.get(id)
    if (typeof authoritative !== 'boolean') {
      backOffUnknownCapability(id, nowMs)
      continue
    }
    if (terminalProviderHasAuthoritativeSnapshot(id) !== authoritative) {
      changedPtyIds.add(id)
    }
    settleCapabilityAnswer(id, authoritative)
  }
}

/** Asks for every due terminal; resolves to the delay until the next retry, or null when none is waiting. */
async function synchronizeTerminalProviderSnapshotCapabilities(
  livePtyIds: readonly string[],
  resolveCapabilities?: SnapshotCapabilityResolver
): Promise<number | null> {
  const nowMs = Date.now()
  if (livePtyIds === lastSynchronizedLivePtyIds && nowMs < earliestUnknownCapabilityRetryAtMs) {
    return unknownCapabilityRetryDelayMs(nowMs)
  }
  const generation = ++synchronizationGeneration
  lastSynchronizedLivePtyIds = livePtyIds
  const live = new Set(livePtyIds.filter((id) => id.length > 0))
  lastSynchronizedLivePtyIdSet = live
  const changedPtyIds = forgetClosedPtys(live)

  const due = [...live].filter((id) => capabilityIsDue(id, nowMs))
  const resolve = resolveCapabilities ?? window.api.pty.getAuthoritativeBufferSnapshotCapabilities
  if (!resolve) {
    due.forEach((id) => backOffUnknownCapability(id, nowMs))
    refreshEarliestUnknownCapabilityRetry()
    publishChangedCapabilities(changedPtyIds)
    return unknownCapabilityRetryDelayMs(nowMs)
  }
  for (let offset = 0; offset < due.length; offset += CAPABILITY_BATCH_SIZE) {
    const batch = due.slice(offset, offset + CAPABILITY_BATCH_SIZE)
    let answers: SnapshotCapability[] | null = null
    let requestFailed = false
    try {
      answers = await resolveSnapshotCapabilityBatch(resolve, batch)
    } catch {
      requestFailed = true
    }
    if (generation !== synchronizationGeneration) {
      publishChangedCapabilities(changedPtyIds)
      // Zero keeps a superseded caller's retry chain alive; the winning startup pass ignores it.
      return 0
    }
    if (answers) {
      recordCapabilityAnswers(batch, answers, nowMs, changedPtyIds)
      continue
    }
    // Unknown support keeps panes mounted, so back off instead of caching "no".
    const unanswered = requestFailed ? batch : due.slice(offset)
    unanswered.forEach((id) => backOffUnknownCapability(id, nowMs))
    // A timed-out provider would time out on every further batch too.
    if (!requestFailed) {
      break
    }
  }
  refreshEarliestUnknownCapabilityRetry()
  publishChangedCapabilities(changedPtyIds)
  return unknownCapabilityRetryDelayMs(Date.now())
}

export async function refreshTerminalProviderSnapshotCapabilities(
  livePtyIds: readonly string[],
  resolveCapabilities?: SnapshotCapabilityResolver
): Promise<number | null> {
  lastSynchronizedLivePtyIds = null
  const changedPtyIds = new Set<string>()
  for (const id of livePtyIds) {
    if (terminalProviderHasAuthoritativeSnapshot(id)) {
      changedPtyIds.add(id)
    }
    authoritativeSnapshotByPtyId.delete(id)
    forgetUnknownCapabilityRetry(id)
  }
  refreshEarliestUnknownCapabilityRetry()
  publishChangedCapabilities(changedPtyIds)
  return synchronizeTerminalProviderSnapshotCapabilities(livePtyIds, resolveCapabilities)
}

export function startTerminalProviderSnapshotCapabilitySynchronization(
  livePtyIds: readonly string[]
): () => void {
  let disposed = false
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  const synchronize = async (): Promise<void> => {
    const retryDelayMs = await synchronizeTerminalProviderSnapshotCapabilities(livePtyIds)
    if (!disposed && retryDelayMs !== null) {
      retryTimer = setTimeout(() => void synchronize(), Math.max(1, retryDelayMs))
    }
  }
  void synchronize()
  return () => {
    disposed = true
    clearTimeout(retryTimer)
  }
}

/** Drops a cached "no" for a live inventory id so its revived session can be asked again. */
export function forgetNegativeCapabilityForLivePty(ptyId: string): boolean {
  if (
    authoritativeSnapshotByPtyId.get(ptyId) !== false ||
    !lastSynchronizedLivePtyIdSet.has(ptyId)
  ) {
    return false
  }
  authoritativeSnapshotByPtyId.delete(ptyId)
  return true
}

/** Revived ids still unknown after their grace go back to main's settled "no": mounted, no timer, re-asked on the next attach. */
export function settleUnansweredRevivedCapability(ptyIds: Iterable<string>): void {
  for (const id of ptyIds) {
    if (capabilityStillAwaited(id)) {
      settleCapabilityAnswer(id, false)
    }
  }
  refreshEarliestUnknownCapabilityRetry()
}

// An answer ends any unknown retry for the id; a stale deadline would keep the inventory loop waking for nothing.
function settleCapabilityAnswer(ptyId: string, authoritative: boolean): void {
  authoritativeSnapshotByPtyId.set(ptyId, authoritative)
  forgetUnknownCapabilityRetry(ptyId)
}

export function capabilityStillAwaited(ptyId: string): boolean {
  return lastSynchronizedLivePtyIdSet.has(ptyId) && !authoritativeSnapshotByPtyId.has(ptyId)
}

export function getTerminalProviderCapabilityEpoch(): number {
  return capabilityEpoch
}

/** Records boolean answers for ids still awaited; returns the ids that became authoritative. */
export function recordRevivedCapabilityAnswers(resolved: readonly SnapshotCapability[]): string[] {
  const changed: string[] = []
  for (const { id, authoritative } of resolved) {
    if (typeof authoritative !== 'boolean' || !capabilityStillAwaited(id)) {
      continue
    }
    if (authoritative) {
      changed.push(id)
    }
    settleCapabilityAnswer(id, authoritative)
  }
  refreshEarliestUnknownCapabilityRetry()
  if (changed.length > 0) {
    publishTerminalProviderCapabilityChange(new Set(changed))
  }
  return changed
}

export function terminalProviderHasAuthoritativeSnapshot(ptyId: string): boolean {
  return authoritativeSnapshotByPtyId.get(ptyId) === true
}

export function terminalProviderAllowsParking(ptyId: string): boolean {
  return authoritativeSnapshotByPtyId.get(ptyId) === true || terminalProviderSessionIsGone(ptyId)
}
