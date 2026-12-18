import { publishTerminalProviderCapabilityChange } from './terminal-provider-capability-revision'

const goneSessionPtyIds = new Set<string>()
// A bound PTY is live under its id, so a late gone answer for it is stale.
const boundSessionPtyIds = new Set<string>()
// A rebind can retire an id while its old probe is still in flight.
const pendingProbeByPtyId = new Map<string, symbol>()
let goneProbeGeneration = 0

/** Startup only: restored ids the provider says no longer exist. Never awaited before reconnect; unknown ids keep today's mounted path. */
export async function probeTerminalProviderGoneSessions(
  ptyIds: readonly string[],
  resolveGone: ((ids: string[]) => Promise<string[]>) | undefined = window.api.pty.getGoneSessionIds
): Promise<void> {
  const generation = goneProbeGeneration
  const candidates = ptyIds.filter(
    (id) => id.length > 0 && !boundSessionPtyIds.has(id) && !pendingProbeByPtyId.has(id)
  )
  if (!resolveGone || candidates.length === 0) {
    return
  }
  const probe = Symbol()
  for (const id of candidates) {
    pendingProbeByPtyId.set(id, probe)
  }
  for (let offset = 0; offset < candidates.length; offset += 512) {
    const batch = candidates.slice(offset, offset + 512)
    let gone: ReadonlySet<string>
    try {
      gone = new Set(await resolveGone(batch))
    } catch {
      gone = new Set()
    }
    if (generation !== goneProbeGeneration) {
      return
    }
    const changedPtyIds = new Set<string>()
    for (const id of batch) {
      if (pendingProbeByPtyId.get(id) !== probe) {
        continue
      }
      pendingProbeByPtyId.delete(id)
      if (gone.has(id) && !goneSessionPtyIds.has(id)) {
        goneSessionPtyIds.add(id)
        changedPtyIds.add(id)
      }
    }
    // Even an inconclusive answer releases sleeping panes waiting for this batch.
    publishTerminalProviderCapabilityChange(changedPtyIds)
  }
}

export function terminalProviderSessionProbePending(ptyId: string): boolean {
  return pendingProbeByPtyId.has(ptyId)
}

/** Spawn or attach proves the session lives under this id, so a pane revived after a gone answer gets ordinary watchers again. */
export function markTerminalProviderSessionBound(ptyId: string): void {
  boundSessionPtyIds.add(ptyId)
  const probing = pendingProbeByPtyId.delete(ptyId)
  if (goneSessionPtyIds.delete(ptyId) || probing) {
    publishTerminalProviderCapabilityChange([ptyId])
  }
}

/** The provider answered that this restored session no longer exists, so a pane remount respawns it and nothing is lost by parking. */
export function terminalProviderSessionIsGone(ptyId: string): boolean {
  return goneSessionPtyIds.has(ptyId)
}

export function pruneTerminalProviderGoneSessions(live: ReadonlySet<string>): void {
  for (const ids of [goneSessionPtyIds, boundSessionPtyIds]) {
    for (const id of ids) {
      if (!live.has(id)) {
        ids.delete(id)
      }
    }
  }
}

/** Returns whether any gone answer or pending probe was dropped, so the caller can publish one change. */
export function clearTerminalProviderGoneSessions(): boolean {
  const changed = goneSessionPtyIds.size > 0 || pendingProbeByPtyId.size > 0
  pendingProbeByPtyId.clear()
  goneSessionPtyIds.clear()
  boundSessionPtyIds.clear()
  goneProbeGeneration += 1
  return changed
}
