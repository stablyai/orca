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
  lease: CodexSharedServerLease,
  quietOnly?: () => void,
  current?: () => boolean,
  moving = false
): Promise<CodexLeaseRelease> {
  const physical = server.physicalConnection
  if (!physical) {
    return { writerStopped: true, workloadGone: true }
  }
  if (server.closed && !server.exited) {
    if (quietOnly || moving) {
      return { writerStopped: false, workloadGone: false }
    }
    // A broken transport proves nothing about the process or its turns; only its exit does.
    await server.stop()
  }
  if (server.exited) {
    return reapedVerdict()
  }
  const writerStopped = await stopSharedServerLeaseWriter(
    server,
    lease,
    RELEASE_REQUEST_TIMEOUT_MS,
    quietOnly,
    current
  )
  if (!writerStopped && !server.exited && !quietOnly && !moving && current?.() !== false) {
    await stopIfAlone()
  }
  if (server.exited) {
    // An exit mid-wait ends every turn waiter without a turn/completed; only the reaped tree
    // can prove this chat's commands are gone.
    return reapedVerdict()
  }
  if (!writerStopped || current?.() === false) {
    return { writerStopped: false, workloadGone: false }
  }
  const listWork = (threads: string[]) =>
    stopCodexSharedChatWorkload({
      rpc: physical,
      threads: [...threads, ...lease.abandonedThreads],
      leaseId: lease.id,
      ...(quietOnly ? { quietOnly } : {}),
      ...(current ? { current } : {}),
      ...(server.sweep ? { sweep: server.sweep } : {}),
      serverPid: server.pid,
      ...(physical.watcherPid !== undefined ? { watcherPid: physical.watcherPid } : {}),
      timeoutMs: RELEASE_REQUEST_TIMEOUT_MS
    }).catch(() => false)
  const ownedThreads = [...lease.threads].filter((id) => lease.liveThreads.has(id))
  if (quietOnly) {
    const checked = await listWork(ownedThreads)
    if (
      [...lease.threads, ...lease.abandonedThreads].some(
        (id) => server.turns.runningOn(id) !== undefined || !ownedThreads.includes(id)
      )
    ) {
      quietOnly()
    }
    if (!checked || current?.() === false || server.closed) {
      return { writerStopped: false, workloadGone: false }
    }
  }
  // Only now do the chat's threads stop routing to it; their late frames are refused.
  server.leases.delete(lease)
  const released = server.router.release(lease)
  const owned = released.filter((threadId) => lease.liveThreads.has(threadId))
  const abandonedGone = (await Promise.all(lease.abandoning)).every(Boolean)
  const commandsGone = quietOnly ? true : await listWork(owned)
  if (!moving && current?.() === false) {
    // A partial cleanup on record would refuse the reopened chat's reattach.
    return { writerStopped: true, workloadGone: false }
  }
  // A chat that resumed one of these threads here owns its subscription now; abandoned threads
  // were already let go by abandon().
  const targets = (moving ? released : owned).filter(
    (threadId) => !server.router.isClaimed(threadId)
  )
  let unsubscribed = false
  if ((!quietOnly || commandsGone) && current?.() !== false) {
    server.threadClosings.linkGroup(
      [...released, ...lease.abandonedThreads],
      targets,
      [...lease.abandonedThreads].filter((threadId) => !server.router.isClaimed(threadId))
    )
    unsubscribed = await unsubscribeCodexThreads(
      physical,
      targets,
      RELEASE_REQUEST_TIMEOUT_MS,
      server.threadClosings,
      moving
    )
  }
  const workloadGone = abandonedGone && commandsGone && unsubscribed
  if (!workloadGone && !server.exited) {
    if (lease.sessionId !== null) {
      server.keep.recordPartial?.(
        lease.sessionId,
        lease.id,
        [...(moving ? released : owned), ...lease.abandonedThreads],
        !quietOnly
      )
    }
    if (!quietOnly && !moving && current?.() !== false) {
      await stopIfAlone()
    }
  }
  return server.exited ? reapedVerdict() : { writerStopped: true, workloadGone }
}
