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
  server: Pick<CodexSharedServer, 'keep' | 'leases' | 'physicalConnection'>,
  deadlineMissed: boolean
): boolean {
  // Kept work can outlive the app even when none of its chats are open here.
  return (
    deadlineMissed &&
    !server.keep.hasHandedOffWork &&
    server.physicalConnection?.relay?.reattached !== true &&
    [...server.leases].every((lease) => !lease.open)
  )
}

/** When chat cleanup is unproven, only stop a process whose other work is accounted for. */
export async function stopSharedCodexServerIfAlone(
  server: Pick<CodexSharedServer, 'draining' | 'keep' | 'leases' | 'physicalConnection' | 'pid'>,
  lease: CodexSharedServerLease,
  deadlineMissed: boolean
): Promise<void> {
  server.draining = true
  // Work handed off at quit or kept from an earlier attach also counts as a sibling.
  const others =
    server.keep.hasHandedOffWork ||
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
