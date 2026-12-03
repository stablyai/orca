// Only local PTYs belong here; remote PIDs cannot be sampled by this host.

export type PtyRegistration = {
  ptyId: string
  worktreeId: string | null
  sessionId: string | null
  paneKey: string | null
  // Capture at spawn to avoid IPC lookups; unavailable PIDs retain zero-attribution rows.
  pid: number | null
  /** From startup restore, before any pane mounted; only this machine's Resource Manager reads it. */
  restoredPaneKey?: string
  lifecycle?: { shutdownRequestedAtMs?: number; exitedAtMs?: number }
}

const registry = new Map<string, PtyRegistration>()
// Kept on mutation so a per-tick "anything to sample?" check stays O(1).
let registeredWithPid = 0

export function registerPty(entry: PtyRegistration): void {
  // Re-registering keeps the entry's place: attribution of overlapping trees follows that order.
  const previous = registry.get(entry.ptyId)
  registeredWithPid += (entry.pid != null ? 1 : 0) - (previous?.pid != null ? 1 : 0)
  const lifecycle = previous?.pid === entry.pid ? previous?.lifecycle : undefined
  registry.set(entry.ptyId, { ...entry, lifecycle: lifecycle ?? {} })
}

export function capturePtyShutdownRequest(ptyId: string): (() => void) | undefined {
  const lifecycle = registry.get(ptyId)?.lifecycle
  if (!lifecycle) {
    return
  }
  const requestedAtMs = Date.now()
  return () => {
    lifecycle.shutdownRequestedAtMs = Math.min(
      lifecycle.shutdownRequestedAtMs ?? requestedAtMs,
      requestedAtMs
    )
  }
}

export function unregisterPty(ptyId: string, exitProven = false): void {
  const existing = registry.get(ptyId)
  if (exitProven && existing?.lifecycle) {
    existing.lifecycle.exitedAtMs = Date.now()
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

export function registeredPtyCount(): number {
  return registry.size
}
