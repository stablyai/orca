import type { CodexSharedServer } from './codex-shared-server'
import { CodexSharedServerLease } from './codex-shared-server-lease'
import type { CodexLeaseRelease } from './codex-shared-lease-host'

/** In-flight unopened-kept delete teardowns per server so concurrent deletes join one proof. */
const inFlightKeptDeletes = new WeakMap<CodexSharedServer, Map<string, Promise<boolean>>>()

/** Stops an unopened kept chat's threads on a shared server (delete before tab reopen): interrupts
 *  its loaded root + subagent subtree, stops its workload commands, unsubscribes its threads, and
 *  retires its kept-run entry. False when turn-stop proof failed or another lease owns a root. */
export function stopUnopenedKeptCodexChat(
  server: CodexSharedServer,
  input: {
    sessionId: string
    workload: string
    rootThreadIds: readonly string[]
    current?: () => boolean
  }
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
  input: {
    sessionId: string
    workload: string
    rootThreadIds: readonly string[]
    current?: () => boolean
  }
): Promise<boolean> {
  const roots = [...new Set(input.rootThreadIds.filter(Boolean))]
  await Promise.all(roots.map(server.threadReleased))
  if (input.current?.() === false) {
    return false
  }
  if (server.exited) {
    await server.afterReap()
    if (server.workloadVerdict() !== 'exited' || input.current?.() === false) {
      return false
    }
    server.keep.partEnded(input.sessionId, input.workload)
    return true
  }
  if (
    [...server.leases].some((lease) => lease.sessionId === input.sessionId) ||
    roots.some((id) => server.router.isClaimed(id))
  ) {
    return false
  }
  const lease = new CodexSharedServerLease(server, {}, input.sessionId, {}, input.workload, true)
  server.leases.add(lease)
  lease.beginDeleteRelease()
  try {
    for (const threadId of roots) {
      server.router.claim(threadId, lease, false, true)
    }
    const result = await server
      .release(lease)
      .catch((): CodexLeaseRelease => ({ writerStopped: false, workloadGone: false }))
    return result.writerStopped && result.workloadGone && !server.keep.exitUnobserved
  } finally {
    lease.endQuietly()
    server.router.leave(lease)
    server.leases.delete(lease)
    server.ended()
  }
}
