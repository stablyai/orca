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
