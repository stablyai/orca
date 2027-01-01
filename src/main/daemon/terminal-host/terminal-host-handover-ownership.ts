import type { Session } from '../sessions/session'
import type { TerminalHostHandoverAccess } from './terminal-host-handover'
import { getActiveRustPtyHostClient } from '../../pty/rust-pty-host/pty-backend'

export type PreparedExport = {
  sessions: Session[]
  pendingRecord?: ReturnType<Session['exportHandoverRecord']>
}
export const preparedSessions = new WeakMap<Map<string, Session>, PreparedExport>()

export async function exportPreparedRecord(
  access: TerminalHostHandoverAccess,
  prepared: PreparedExport,
  session: Session
) {
  // A storage retry may start while the previous attempt is still exporting a record.
  if (prepared.pendingRecord) {
    await prepared.pendingRecord.catch(() => {})
  }
  if (preparedSessions.get(access.sessions) !== prepared) {
    return null
  }
  prepared.pendingRecord = session.exportHandoverRecord()
  try {
    const record = await prepared.pendingRecord
    return preparedSessions.get(access.sessions) === prepared ? record : null
  } finally {
    prepared.pendingRecord = undefined
  }
}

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
  const prepared = preparedSessions.get(access.sessions)
  const sessions = prepared?.sessions ?? []
  await rustClient.abortHandover(5000, invalidateLifecycleOnGap(sessions))
  // Another abort may already have retired this export and allowed the next one to start.
  if (!prepared || preparedSessions.get(access.sessions) !== prepared) {
    return true
  }
  preparedSessions.delete(access.sessions)
  // The in-flight record can prepare its lease after the output flush. The exporter reports errors.
  if (prepared.pendingRecord) {
    await prepared.pendingRecord.catch(() => {})
    if (preparedSessions.has(access.sessions)) {
      return true
    }
  }
  await Promise.all(sessions.map((s) => s.abortShellLifecycleHandover()))
  return true
}

export function detachTerminalHostSessionsForHandover(access: TerminalHostHandoverAccess): void {
  for (const session of preparedSessions.get(access.sessions)?.sessions ?? []) {
    session.commitShellLifecycleHandover()
  }
  preparedSessions.delete(access.sessions)
  for (const session of access.sessions.values()) {
    session.detachForHandover()
  }
  access.sessions.clear()
}
