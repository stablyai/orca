import { usageLimitContinueIdentity as identity } from './structured-agent-session-usage-limit-chain'
import type { UsageLimitContinueIdentity } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import type {
  ContinueCut,
  UsageLimitCutRecords
} from './structured-agent-session-usage-limit-continue-deps'

/** Applies one cut's record change, serialized, only while the journal still holds that cut. */
export function recordUsageLimitContinueCut(
  records: UsageLimitCutRecords,
  input: ContinueCut,
  apply: (id: string, cut: UsageLimitContinueIdentity, resetFromSwitch?: true) => Promise<unknown>
): Promise<void> {
  return records.serialize(input.sessionId, async () => {
    // Read through the journal: a chat that isn't loaded has no cached cut, and a cancel or
    // resume that can't see one must still apply rather than report success over nothing.
    const cut = await records.cold.read(input.sessionId, true)
    if (!cut || identity(cut) !== identity(input)) {
      return
    }
    const { sessionId, turnItemId, resetsAt } = input
    await apply(sessionId, { turnItemId, resetsAt }, cut.resetFromSwitch)
    records.publish(sessionId)
  })
}

/** Follows the setting: a turn either way republishes every loaded cut, since each one's state
 *  depends on it. Returns the unsubscribe. */
export function watchUsageLimitAutoContinueSetting(watch: {
  settings: {
    subscribe(listener: () => void): () => void
  }
  isEnabled: () => boolean
  changed: () => void
  republish: () => Promise<void>
  logger: { warn(message: string, detail: { scope: string; error: unknown }): void }
}): () => void {
  let enabled = watch.isEnabled()
  return watch.settings.subscribe(() => {
    // Other settings writes change nothing published here.
    if (watch.isEnabled() === enabled) {
      return
    }
    enabled = !enabled
    watch.changed()
    void watch
      .republish()
      .catch((error: unknown) =>
        watch.logger.warn('publishing schedules failed', { scope: 'usage-limit-continue', error })
      )
  })
}

/** Republishes every loaded chat's cut: only a loaded chat has a schedule whose state can change. */
export async function republishLoadedUsageLimitCuts(
  reads: { sessions: ReadonlyMap<string, unknown>; publish: (id: string) => void },
  cold: { readForSweep(id: string): Promise<unknown> }
): Promise<void> {
  for (const id of reads.sessions.keys()) {
    const cut = await cold.readForSweep(id)
    if (cut !== 'unreadable' && cut !== null) {
      reads.publish(id)
    }
  }
}

/** Replaces the shown-chat set and drops what the sweep kept for chats that just closed. */
export function retainUsageLimitShownCuts(
  previous: ReadonlySet<string>,
  visible: readonly string[],
  told: ReadonlySet<(sessionId?: string) => void>,
  attempts: Map<string, unknown>,
  cold: { retain(shown: Set<string>): void },
  holds: { retain(shown: Set<string>): void }
): Set<string> {
  const shown = new Set(visible)
  // A closed chat has no status publish when it never loaded: say its continue ended here.
  for (const id of previous) {
    if (shown.has(id)) {
      continue
    }
    told.forEach((listener) => listener(id))
    attempts.delete(id)
  }
  cold.retain(shown)
  holds.retain(shown)
  return shown
}
