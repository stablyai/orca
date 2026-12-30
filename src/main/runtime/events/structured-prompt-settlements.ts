import type { StructuredAttentionState } from '#shared/agent-session/view/agent-session-attention'
import { notifyRuntimeListeners } from './runtime-listener-delivery'

type Listener = (state: StructuredAttentionState) => void

/** Chat prompts that settled: phones drop their notification, then listeners close a desktop banner. */
export class StructuredPromptSettlements {
  private readonly listeners = new Set<Listener>()

  constructor(
    private readonly reconcilePhones: (
      state: StructuredAttentionState,
      source?: 'desktop-queue'
    ) => void
  ) {}

  /** `state` holds the prompts still pending on this host, or a remote session's settled one. */
  settle(state: StructuredAttentionState, source?: 'desktop-queue'): void {
    this.reconcilePhones(state, source)
    notifyRuntimeListeners(
      this.listeners,
      (listener) => listener(state),
      'structured prompt settlement'
    )
  }

  onSettled(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}
