// Only local PTYs belong here; remote PIDs cannot be sampled by this host.
import { isTeammatePty } from '../runtime/terminal/records/pty-audience'

import {
  isProvenProcessExit,
  isUnobservedTerminalExit,
  type TerminalExitCause
} from '../../shared/terminal/pty/lifecycle/terminal-exit-cause'

export type PtyRegistration = {
  ptyId: string
  worktreeId: string | null
  sessionId: string | null
  paneKey: string | null
  // Capture at spawn to avoid IPC lookups; unavailable PIDs retain zero-attribution rows.
  pid: number | null
  /** From startup restore, before any pane mounted; only this machine's Resource Manager reads it. */
  restoredPaneKey?: string
  rootStartedAtMs?: number
  incarnationId?: string
  lifetime?: { awaitingExit?: true; exit?: { atMs: number; kind: TerminalExitCause['kind'] } }
}

const registry = new Map<string, PtyRegistration>()
// Kept on mutation so a per-tick "anything to sample?" check stays O(1).
let registeredWithPid = 0

export function registerPty(entry: PtyRegistration): void {
  // Re-registering keeps the entry's place: attribution of overlapping trees follows that order.
  const previous = registry.get(entry.ptyId)
  registeredWithPid += (entry.pid != null ? 1 : 0) - (previous?.pid != null ? 1 : 0)
  const sameIncarnation =
    entry.incarnationId &&
    previous?.pid === entry.pid &&
    previous.incarnationId === entry.incarnationId
  const rootStartedAtMs =
    entry.rootStartedAtMs ?? (sameIncarnation ? previous?.rootStartedAtMs : undefined)
  const lifetime = entry.incarnationId
    ? ((sameIncarnation && previous?.rootStartedAtMs === rootStartedAtMs
        ? previous.lifetime
        : undefined) ?? {})
    : undefined
  registry.set(entry.ptyId, { ...entry, rootStartedAtMs, lifetime })
}

export function noteObservedPtyProcessExit(
  ptyId: string,
  incarnationId: string | undefined,
  code: number,
  cause?: TerminalExitCause
): void {
  const pty = registry.get(ptyId)
  if (
    pty?.lifetime &&
    pty.incarnationId === incarnationId &&
    isProvenProcessExit(code) &&
    !(cause && isUnobservedTerminalExit(cause))
  ) {
    pty.lifetime.exit ??= { atMs: Date.now(), kind: cause?.kind ?? 'unknown' }
    if (pty.lifetime.awaitingExit) {
      unregisterPty(ptyId)
    }
  }
}

export function unregisterPty(ptyId: string, awaitObservedExit = false): void {
  const existing = registry.get(ptyId)
  if (awaitObservedExit && existing?.lifetime && !existing.lifetime.exit) {
    existing.lifetime.awaitingExit = true
    return
  }
  if (existing && registry.delete(ptyId) && existing.pid != null) {
    registeredWithPid -= 1
  }
}

/** The shell PID a PTY published at spawn or adoption; null when its host published none. */
export function getRegisteredPtyPid(ptyId: string): number | null {
  return registry.get(ptyId)?.pid ?? null
}

export function hasRegisteredPtyWithPid(): boolean {
  return registeredWithPid > 0
}

export function listRegisteredPtys(): PtyRegistration[] {
  return [...registry.values()]
}

/** The owner's terminals (`isOwnerPty`'s complement of a teammate's own), which the Resource
 *  Manager files under workspaces, and each teammate's own, which it groups by teammate. */
export function partitionRegisteredPtys(): {
  owner: PtyRegistration[]
  teammates: PtyRegistration[]
} {
  const owner: PtyRegistration[] = []
  const teammates: PtyRegistration[] = []
  for (const pty of registry.values()) {
    ;(isTeammatePty(pty.ptyId, pty) ? teammates : owner).push(pty)
  }
  return { owner, teammates }
}

export function registeredPtyCount(): number {
  return registry.size
}
