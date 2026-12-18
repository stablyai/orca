// Only local PTYs belong here; remote PIDs cannot be sampled by this host.
import { isTeammatePty } from '../runtime/terminal/records/pty-audience'

export type PtyRegistration = {
  ptyId: string
  worktreeId: string | null
  sessionId: string | null
  paneKey: string | null
  // Capture at spawn to avoid IPC lookups. Null means the tree cannot be attributed.
  pid: number | null
  /** From startup restore, before any pane mounted; only this machine's Resource Manager reads it. */
  restoredPaneKey?: string
}

const registry = new Map<string, PtyRegistration>()
const removalObservers = new Set<Set<string>>()

export function trackPtyRemovals() {
  const removed = new Set<string>()
  removalObservers.add(removed)
  return { removed, dispose: () => removalObservers.delete(removed) }
}

export function registeredPty(ptyId: string): PtyRegistration | undefined {
  return registry.get(ptyId)
}
// Kept on mutation so a per-tick "anything to sample?" check stays O(1).
let registeredWithPid = 0

export function registerPty(entry: PtyRegistration): void {
  // Re-registering keeps the entry's place: attribution of overlapping trees follows that order.
  const previous = registry.get(entry.ptyId)
  registeredWithPid += (entry.pid != null ? 1 : 0) - (previous?.pid != null ? 1 : 0)
  registry.set(entry.ptyId, entry)
}

export function unregisterPty(ptyId: string): void {
  for (const removed of removalObservers) {
    removed.add(ptyId)
  }
  const existing = registry.get(ptyId)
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

export function countPtysWithoutPid(): number {
  return registry.size - registeredWithPid
}
