import type {
  AgentSessionModAskAnswer,
  AgentSessionModPaneOperation,
  AgentSessionModPaneResult
} from './agent-session-mod-panes'

/** How long after an ask the host still lets a window claim it. */
export const MOD_ASK_CLAIM_MS = 3_000
/** How long a claim may take. With the above, no window acts once the host has given up. */
const CLAIM_REPLY_MS = 1_500

/** Does what a mod asked, once this window holds the ask; a late or lost claim does nothing. */
export async function answerModAsk(
  askId: string,
  act: (operation: AgentSessionModPaneOperation) => Promise<AgentSessionModPaneResult>,
  run: () => Promise<AgentSessionModAskAnswer>
): Promise<void> {
  const sentAt = performance.now()
  const claim = await act({ action: 'claim', askId })
  if (claim.status !== 'ok' || claim.handled !== true) {
    return
  }
  const answer =
    performance.now() - sentAt > CLAIM_REPLY_MS
      ? { done: false }
      : await run().catch(() => ({ done: false }))
  await act({ action: 'answer', askId, ...answer })
}
