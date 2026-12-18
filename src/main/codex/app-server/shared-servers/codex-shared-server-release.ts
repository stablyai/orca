import type { CodexSharedServer } from './codex-shared-server'
import type { CodexSharedServerLease } from './codex-shared-server-lease'
import type { CodexLeaseRelease } from './codex-shared-lease-host'
import {
  stopCodexSharedChatWorkload,
  unsubscribeCodexThreads
} from './codex-shared-server-chat-workload'
import { stopSharedServerLeaseWriter } from './codex-shared-server-writer-stop'

export const RELEASE_REQUEST_TIMEOUT_MS = 5_000

export async function stopLeaseWork(
  server: CodexSharedServer,
  stopIfAlone: () => Promise<void>,
  reapedVerdict: () => Promise<CodexLeaseRelease>,
  lease: CodexSharedServerLease
): Promise<CodexLeaseRelease> {
  const physical = server.physicalConnection
  if (!physical) {
    return { writerStopped: true, workloadGone: true }
  }
  if (server.closed && !server.exited) {
    // A broken transport proves nothing about the process or its turns; only its exit does.
    await server.stop()
  }
  if (server.exited) {
    return reapedVerdict()
  }
  const writerStopped = await stopSharedServerLeaseWriter(server, lease, RELEASE_REQUEST_TIMEOUT_MS)
  if (!writerStopped && !server.exited) {
    await stopIfAlone()
  }
  if (server.exited) {
    // An exit mid-wait ends every turn waiter without a turn/completed; only the reaped tree
    // can prove this chat's commands are gone.
    return reapedVerdict()
  }
  if (!writerStopped) {
    return { writerStopped: false, workloadGone: false }
  }
  // Only now do the chat's threads stop routing to it; their late frames are refused.
  server.leases.delete(lease)
  // A helper named only in history never loaded here: nothing to list, stop or unsubscribe.
  const owned = server.router.release(lease).filter((threadId) => lease.liveThreads.has(threadId))
  // Threads that opened after the chat left are let go here, and their commands stopped below.
  const abandonedGone = (await Promise.all(lease.abandoning)).every(Boolean)
  // Turns ending doesn't end the commands they started; the chat's own are stopped alone. Each
  // step runs even if an earlier one failed; any failure leaves the workload unproven.
  const commandsGone = await stopCodexSharedChatWorkload({
    rpc: physical,
    threads: [...owned, ...lease.abandonedThreads],
    leaseId: lease.id,
    ...(server.sweep ? { sweep: server.sweep } : {}),
    serverPid: server.pid,
    ...(physical.watcherPid !== undefined ? { watcherPid: physical.watcherPid } : {}),
    timeoutMs: RELEASE_REQUEST_TIMEOUT_MS
  }).catch(() => false)
  // A chat that resumed one of these threads here owns its subscription now; abandoned threads
  // were already let go by abandon().
  const unsubscribed = await unsubscribeCodexThreads(
    physical,
    owned.filter((threadId) => !server.router.isClaimed(threadId)),
    RELEASE_REQUEST_TIMEOUT_MS,
    server.threadClosings
  )
  const workloadGone = abandonedGone && commandsGone && unsubscribed
  if (!workloadGone && !server.exited) {
    if (lease.sessionId !== null) {
      server.keep.recordPartial?.(
        lease.sessionId,
        lease.id,
        [...owned, ...lease.abandonedThreads],
        true
      )
    }
    await stopIfAlone()
  }
  return server.exited ? reapedVerdict() : { writerStopped: true, workloadGone }
}
