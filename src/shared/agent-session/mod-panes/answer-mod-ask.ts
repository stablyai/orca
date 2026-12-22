import type {
  AgentSessionModAskAnswer,
  AgentSessionModPaneOperation,
  AgentSessionModPaneResult
} from './agent-session-mod-panes'

/** How long after an ask the host still lets a window claim it. */
export const MOD_ASK_CLAIM_MS = 3_000
/** How long a claim may take. With the above, no window acts once the host has given up. */
const CLAIM_REPLY_MS = 1_500

export type ModAsks = {
  /** Does what a mod asked, once this window holds the ask; one lost, late or ended does nothing. */
  answer: (
    askId: string,
    run: () => Promise<AgentSessionModAskAnswer>,
    /** `waitMs` lets another window claim it first; `able`, asked then, leaves it to the others. */
    yields?: { waitMs?: number; able?: () => boolean }
  ) => Promise<void>
  /** The host gave up on the ask. */
  ended: (askId: string) => void
  /** The window left the chat these came from. */
  close: () => void
}

/** The asks of one chat's mods, as one window answers them. */
export function openModAsks(
  act: (operation: AgentSessionModPaneOperation) => Promise<AgentSessionModPaneResult>
): ModAsks {
  const open = new Set<string>()
  return {
    answer: async (askId, run, { waitMs = 0, able } = {}) => {
      open.add(askId)
      if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitMs))
        if (!open.has(askId)) {
          return
        }
      }
      if (able && !able()) {
        open.delete(askId)
        return
      }
      const sentAt = performance.now()
      const claim = await act({ action: 'claim', askId })
      const stands = open.delete(askId) && performance.now() - sentAt <= CLAIM_REPLY_MS
      if (claim.status !== 'ok' || claim.claimId === undefined) {
        return
      }
      const answer = stands ? await run().catch(() => ({ done: false })) : { done: false }
      await act({ action: 'answer', askId, claimId: claim.claimId, ...answer })
    },
    ended: (askId) => void open.delete(askId),
    close: () => open.clear()
  }
}
