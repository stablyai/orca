import type { CodexSharedServer } from './codex-shared-server'
import type { CodexSharedServerLease } from './codex-shared-server-lease'

/** Stops the physical process and reports whether its exit was proven. */
export async function stopSharedCodexServer(
  server: Pick<CodexSharedServer, 'draining' | 'ready' | 'physicalConnection'>
): Promise<boolean> {
  server.draining = true
  await server.ready.catch(() => {})
  if (!server.physicalConnection) {
    return true
  }
  return (
    (await server.physicalConnection.close()) &&
    server.physicalConnection.closeResult?.root === 'exited'
  )
}

export function canRetireAfterCodexRequestDeadline(
  server: Pick<CodexSharedServer, 'leases' | 'physicalConnection'>,
  deadlineMissed: boolean
): boolean {
  // Kept work can outlive the app even when none of its chats are open here.
  return (
    deadlineMissed &&
    server.physicalConnection?.relay?.reattached !== true &&
    [...server.leases].every((lease) => !lease.open && !lease.handedOff)
  )
}

/** When chat cleanup is unproven, only stop a process whose other work is accounted for. */
export async function stopSharedCodexServerIfAlone(
  server: Pick<CodexSharedServer, 'draining' | 'leases' | 'physicalConnection' | 'pid'>,
  lease: CodexSharedServerLease,
  deadlineMissed: boolean
): Promise<void> {
  server.draining = true
  // A reattached server may run kept work of chats not open here yet: those count as others.
  const others =
    [...server.leases].some((other) => other !== lease) ||
    server.physicalConnection?.relay?.reattached === true
  if (
    (others && !canRetireAfterCodexRequestDeadline(server, deadlineMissed)) ||
    !server.physicalConnection
  ) {
    console.warn(`[codex-shared-server] pid ${server.pid ?? '?'}: chat work outlived cleanup`)
    return
  }
  await server.physicalConnection.close()
}
