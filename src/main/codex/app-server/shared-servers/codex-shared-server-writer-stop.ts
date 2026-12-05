import { mapSettledWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import type {
  CodexAppServerConnection,
  CodexThreadSpawnSources
} from '../codex-app-server-connection-types'
import { isCodexAppServerRequestError } from '../codex-app-server-request-error'
import { readRecord } from '../codex-item-field-readers'
import { readCodexTurnStatus } from '../codex-structured-thread-facts'
import { CodexSharedServerLease } from './codex-shared-server-lease'
import type { CodexLeaseRelease } from './codex-shared-lease-host'
import type { CodexSharedServer } from './codex-shared-server'
import type { CodexSharedServerTurns } from './codex-shared-server-turns'
import { CODEX_SHARED_METADATA_READS } from './codex-shared-server-open-work'
import { discoverCodexLoadedSubtree } from './codex-thread-subtree-stop'

/** How long an interrupted turn has to report turn/completed before Stop counts it unproven. */
const TURN_STOP_PROOF_MS = 10_000

type Reads = Pick<CodexAppServerConnection, 'request'>

export type StopCodexLeaseWriterOptions = {
  spawnSources?: CodexThreadSpawnSources
  isHeldByOther?: (threadId: string) => boolean
  claimDiscovered?: (threadId: string) => void
}

/** Codex rejects `thread/turns/list` with -32600 before a started thread receives its first user message. */
function isCodexUnmaterializedThreadTurnsError(error: unknown): boolean {
  return (
    isCodexAppServerRequestError(error) &&
    error.code === -32600 &&
    /not materialized yet/i.test(error.message)
  )
}

/** Ephemeral threads have no persisted history, so Codex rejects `thread/turns/list` with -32600. */
function isCodexEphemeralThreadTurnsError(error: unknown): boolean {
  return (
    isCodexAppServerRequestError(error) &&
    error.code === -32600 &&
    /ephemeral threads do not support thread\/turns\/list/i.test(error.message)
  )
}

/** Live thread status for an ephemeral thread: true only when Codex positively reports no active turn. */
async function isCodexEphemeralThreadIdle(
  reads: Reads,
  threadId: string,
  timeoutMs: number
): Promise<boolean> {
  const raw = await reads.request('thread/read', { threadId, includeTurns: false }, { timeoutMs })
  const status = readRecord(readRecord(readRecord(raw).thread).status)
  return status.type === 'idle' || status.type === 'notLoaded' || status.type === 'systemError'
}

/** Turns that started before this app attached (or via a subagent mailbox after an interrupt) may
 *  have no live notification yet: each thread with none known is read, and a running one noted.
 *  False when a read failed (its state is unknown). */
export async function seedRunningCodexTurns(
  reads: Reads,
  threads: Iterable<string>,
  turns: CodexSharedServerTurns,
  timeoutMs: number
): Promise<boolean> {
  const unknown = [...threads].filter((threadId) => turns.runningOn(threadId) === undefined)
  const settled = await mapSettledWithConcurrency(
    unknown,
    CODEX_SHARED_METADATA_READS,
    async (threadId) => {
      let raw: unknown
      try {
        raw = await reads.request(
          'thread/turns/list',
          { threadId, sortDirection: 'desc', limit: 1 },
          { timeoutMs }
        )
      } catch (error) {
        if (isCodexUnmaterializedThreadTurnsError(error)) {
          return
        }
        if (
          isCodexEphemeralThreadTurnsError(error) &&
          (await isCodexEphemeralThreadIdle(reads, threadId, timeoutMs))
        ) {
          return
        }
        throw error
      }
      const page = readRecord(raw)
      const turn = readRecord(Array.isArray(page.data) ? page.data[0] : null)
      if (typeof turn.id === 'string' && readCodexTurnStatus(turn) === 'inProgress') {
        turns.noteStarted(threadId, turn.id)
      }
    }
  )
  return settled.every((read) => read.status === 'fulfilled')
}

/** Discovers every loaded thread in this lease's subtree, claims newly discovered descendants,
 *  and marks loaded lease threads live so workload cleanup and unsubscribe reach them. */
async function discoverAndClaimSubtree(
  reads: Reads,
  lease: CodexSharedServerLease,
  timeoutMs: number,
  options: StopCodexLeaseWriterOptions
): Promise<{ ok: boolean; loadedSubtree: string[] }> {
  const roots = [...lease.threads, ...lease.abandonedThreads]
  if (roots.length === 0) {
    return { ok: true, loadedSubtree: [] }
  }
  const result = await discoverCodexLoadedSubtree({
    reads,
    roots,
    timeoutMs,
    ...(options.spawnSources ? { spawnSources: options.spawnSources } : {}),
    ...(options.isHeldByOther ? { isHeldByOther: options.isHeldByOther } : {})
  })
  for (const threadId of result.loadedSubtree) {
    if (!lease.threads.has(threadId) && !lease.abandonedThreads.has(threadId)) {
      options.claimDiscovered?.(threadId)
    }
    if (lease.threads.has(threadId)) {
      lease.liveThreads.add(threadId)
    }
  }
  return { ok: result.ok, loadedSubtree: result.loadedSubtree }
}

/** Interrupts every turn on the chat's threads, discovered native subagents included, and re-checks
 *  once after the interrupt pass settles for any follow-up turn started by a subagent mailbox. */
export async function stopCodexLeaseWriter(
  physical: Pick<CodexAppServerConnection, 'request'>,
  lease: CodexSharedServerLease,
  turns: CodexSharedServerTurns,
  requestTimeoutMs: number,
  /** The server's shared, limited reads, for a restored chat's turns. */
  reads: Reads = physical,
  writerOptions: StopCodexLeaseWriterOptions = {}
): Promise<boolean> {
  const options = { timeoutMs: requestTimeoutMs }
  const discovered = await discoverAndClaimSubtree(reads, lease, requestTimeoutMs, writerOptions)
  // Unlisted, the close stays unproven: the chat keeps routing its threads and the server runs on.
  const seeded =
    discovered.ok &&
    (await seedRunningCodexTurns(reads, discovered.loadedSubtree, turns, requestTimeoutMs))
  // Opens that answer from here on are abandoned (lease.ts), so none outlives the chat.
  await turns.waitUntil(
    () => lease.pendingOpens.size === 0 && !turns.anyStartPending([...lease.threads]),
    requestTimeoutMs
  )
  // A resume that answered during the wait may hold a turn no frame showed.
  const abandonedSeeded =
    lease.abandonedThreads.size === 0 ||
    (await seedRunningCodexTurns(reads, lease.abandonedThreads, turns, requestTimeoutMs))
  // Shared with earlier attempts, so a retry never interrupts the same turn twice.
  const interrupted = lease.interruptedTurns
  let recheckOk = true
  let lastDiscovery = discovered
  for (let pass = 0; pass < 2; pass += 1) {
    const running = [...lease.threads, ...lease.abandonedThreads].flatMap((threadId) => {
      const turnId = turns.runningOn(threadId)
      return turnId && !interrupted.has(turnId) ? [{ threadId, turnId }] : []
    })
    if (running.length === 0 && pass > 0) {
      break
    }
    const completions: Promise<boolean>[] = []
    await mapSettledWithConcurrency(
      running,
      CODEX_SHARED_METADATA_READS,
      async ({ threadId, turnId }) => {
        interrupted.add(turnId)
        completions.push(
          turns.waitUntil(
            () => turns.runningOn(threadId) !== turnId,
            requestTimeoutMs + TURN_STOP_PROOF_MS,
            threadId
          )
        )
        // Unsent or refused: the next Stop sends it again.
        await physical.request('turn/interrupt', { threadId, turnId }, options).then(
          () => lease.refusedInterrupts.delete(turnId),
          () => {
            interrupted.delete(turnId)
            lease.refusedInterrupts.add(turnId)
          }
        )
      }
    )
    await Promise.all(completions)
    // A child can appear between the first listing and turn seeding, even on an empty first pass.
    // Re-check after interrupts too, so a new turn on the final pass leaves Stop unproven.
    lastDiscovery = await discoverAndClaimSubtree(reads, lease, requestTimeoutMs, writerOptions)
    const reseeded =
      lastDiscovery.ok &&
      (await seedRunningCodexTurns(reads, lastDiscovery.loadedSubtree, turns, requestTimeoutMs))
    recheckOk = recheckOk && reseeded
  }
  const quiet = (): boolean => {
    const threads = [...lease.threads, ...lease.abandonedThreads]
    return (
      lease.pendingOpens.size === 0 &&
      !turns.anyStartPending(threads) &&
      threads.every((threadId) => turns.runningOn(threadId) === undefined)
    )
  }
  let readsOk = seeded && abandonedSeeded && recheckOk
  if (readsOk && quiet()) {
    // After the last turn reads, an additional descendant leaves this attempt unproven.
    const checked = new Set(lastDiscovery.loadedSubtree)
    const final = await discoverAndClaimSubtree(reads, lease, requestTimeoutMs, writerOptions)
    readsOk = final.ok && final.loadedSubtree.every((threadId) => checked.has(threadId))
  }
  // A read that failed may fail again: a retry waits for a change, or a slow timer.
  lease.readsFailed = !readsOk
  return readsOk && quiet()
}

/** Stops a shared server lease's writer using the server's shared read limiter, spawn cache, and router. */
export function stopSharedServerLeaseWriter(
  server: CodexSharedServer,
  lease: CodexSharedServerLease,
  requestTimeoutMs: number
): Promise<boolean> {
  if (!server.physicalConnection) {
    return Promise.resolve(true)
  }
  return stopCodexLeaseWriter(
    server.physicalConnection,
    lease,
    server.turns,
    requestTimeoutMs,
    server.keep.limited(server.physicalConnection, { priority: -1 }),
    {
      spawnSources: server.keep.spawnSources,
      isHeldByOther: (threadId) => server.router.heldByOther(threadId, lease),
      claimDiscovered: (threadId) => server.router.claim(threadId, lease)
    }
  )
}

/** In-flight unopened-kept delete teardowns per server so concurrent deletes join one proof. */
const inFlightKeptDeletes = new WeakMap<CodexSharedServer, Map<string, Promise<boolean>>>()

/** Stops an unopened kept chat's threads on a shared server (delete before tab reopen): interrupts
 *  its loaded root + subagent subtree, stops its workload commands, unsubscribes its threads, and
 *  retires its kept-run entry. False when turn-stop proof failed or another lease owns a root. */
export function stopUnopenedKeptCodexChat(
  server: CodexSharedServer,
  input: { sessionId: string; workload: string; rootThreadIds: readonly string[] }
): Promise<boolean> {
  const key = `${input.sessionId}\0${input.workload}`
  let active = inFlightKeptDeletes.get(server)
  if (!active) {
    active = new Map()
    inFlightKeptDeletes.set(server, active)
  }
  const existing = active.get(key)
  if (existing) {
    return existing
  }
  const run = runUnopenedKeptDelete(server, input).finally(() => {
    if (active.get(key) === run) {
      active.delete(key)
    }
  })
  active.set(key, run)
  return run
}

async function runUnopenedKeptDelete(
  server: CodexSharedServer,
  input: { sessionId: string; workload: string; rootThreadIds: readonly string[] }
): Promise<boolean> {
  if (server.exited) {
    await server.afterReap()
    // A lost relay or a hand-back reads as exited without that exit being observed: no proof.
    if (server.keep.exitUnobserved || server.workloadVerdict() !== 'exited') {
      return false
    }
    server.keep.partEnded(input.sessionId, input.workload)
    return true
  }
  const lease = new CodexSharedServerLease(server, {}, input.sessionId, {}, input.workload, true)
  server.leases.add(lease)
  lease.beginDeleteRelease()
  for (const threadId of input.rootThreadIds) {
    if (!threadId) {
      continue
    }
    if (server.router.heldByOther(threadId, lease)) {
      lease.endQuietly()
      server.router.leave(lease)
      server.leases.delete(lease)
      server.ended()
      return false
    }
    server.router.claim(threadId, lease, false, true)
  }
  const result = await server
    .release(lease)
    .catch((): CodexLeaseRelease => ({ writerStopped: false, workloadGone: false }))
  // An exit during the release that wasn't observed (a lost relay, a hand-back) proves nothing.
  if (!result.writerStopped || !result.workloadGone || server.keep.exitUnobserved) {
    // Never leave a temporary delete lease pinned on a shared server; release it cleanly so a
    // retry can re-discover and interrupt the chat's subtree again.
    lease.endQuietly()
    server.router.leave(lease)
    server.leases.delete(lease)
    server.ended()
    return false
  }
  lease.endQuietly()
  server.keep.partEnded(input.sessionId, input.workload)
  return true
}
