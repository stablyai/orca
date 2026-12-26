import type { Session } from '../sessions/session'
import type { TerminalHostHandoverAccess } from './terminal-host-handover'
import { getActiveRustPtyHostClient } from '../../pty/rust-pty-host/pty-backend'

export const preparedSessions = new WeakMap<Map<string, Session>, Session[]>()
export function invalidateLifecycleOnGap(sessions: Session[]) {
  return (ptyId: number) => {
    for (const session of sessions) {
      session.invalidateShellLifecycleOutputGap(ptyId)
    }
  }
}

export async function abortTerminalHostHandover(
  rustClient: ReturnType<typeof getActiveRustPtyHostClient>,
  access: TerminalHostHandoverAccess
): Promise<boolean> {
  if (!rustClient?.isDetachedHost || rustClient !== getActiveRustPtyHostClient()) {
    return false
  }
  const sessions = preparedSessions.get(access.sessions) ?? []
  await rustClient.abortHandover(5000, invalidateLifecycleOnGap(sessions))
  preparedSessions.delete(access.sessions)
  await Promise.all(sessions.map((s) => s.abortShellLifecycleHandover()))
  return true
}

export function detachTerminalHostSessionsForHandover(access: TerminalHostHandoverAccess): void {
  for (const session of preparedSessions.get(access.sessions) ?? []) {
    session.commitShellLifecycleHandover()
  }
  preparedSessions.delete(access.sessions)
  for (const session of access.sessions.values()) {
    session.detachForHandover()
  }
  access.sessions.clear()
}
