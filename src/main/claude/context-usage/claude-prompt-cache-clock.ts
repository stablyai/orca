import type { AgentSessionPromptCacheClock } from '../../../shared/agent-session/conversation-context/agent-session-prompt-cache'
import { isRootClaudeFrame } from '../structured/turns/claude-turn-opening'

const ONE_HOUR_MS = 60 * 60_000
const FIVE_MINUTES_MS = 5 * 60_000

function tokens(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/** The main thread's prompt cache as its last request left it: the cache lives from the request's
 *  start, and Claude reports which lifetime it wrote on that request's `message_start`. */
export class ClaudePromptCacheClock {
  private clock: AgentSessionPromptCacheClock | null = null
  /** A kept agent's replayed output arrives now, not when its requests ran: trust Orca's next send. */
  private replaying = false

  get current(): AgentSessionPromptCacheClock | null {
    return this.clock
  }

  replayingKeptAgent(): void {
    this.replaying = true
    this.clock = null
  }

  sent(): void {
    this.replaying = false
  }

  observe(message: Record<string, unknown>, observedAt: number | undefined): void {
    const event = message.event as Record<string, unknown> | undefined
    if (message.type !== 'stream_event' || event?.type !== 'message_start') {
      return
    }
    if (this.replaying || !isRootClaudeFrame(message)) {
      return
    }
    const usage = (event.message as Record<string, unknown> | undefined)?.usage as
      | Record<string, unknown>
      | undefined
    if (!usage) {
      return
    }
    const written = usage.cache_creation as Record<string, unknown> | undefined
    // A request served wholly from cache writes nothing but still renews the lifetime it read;
    // one that neither read nor wrote cache left nothing warm.
    // Any five-minute write means part of the prompt lives only five minutes.
    const ttlMs =
      tokens(written?.ephemeral_5m_input_tokens) > 0
        ? FIVE_MINUTES_MS
        : tokens(written?.ephemeral_1h_input_tokens) > 0
          ? ONE_HOUR_MS
          : tokens(usage.cache_read_input_tokens) > 0
            ? (this.clock?.ttlMs ?? null)
            : null
    if (ttlMs === null) {
      this.clock = null
      return
    }
    this.clock = {
      // The cache lives from the request; the frame arrives after its time to first token.
      requestedAt: (observedAt ?? Date.now()) - tokens(message.ttft_ms),
      ttlMs,
      contextTokens:
        tokens(usage.input_tokens) +
        tokens(usage.cache_read_input_tokens) +
        tokens(usage.cache_creation_input_tokens)
    }
  }
}
