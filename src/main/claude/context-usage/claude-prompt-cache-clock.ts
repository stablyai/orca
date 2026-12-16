import type { AgentSessionPromptCacheClock } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-idle-compaction'
import {
  finishChatResponseOutput,
  recordChatResponseUsage
} from '../../usage/agent-window/chat-response-usage-ledger'
import { contextTokensFromUsage } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { isRootClaudeFrame } from '../structured/turns/claude-turn-opening'
import { claudeRecord } from '../structured/journal/claude-structured-item-translation'
import { claudeContextResetKind, claudeTokenUsage, positiveCount } from './claude-context-usage'

type Fields = Record<string, unknown>
type Frame = { message: Fields; observedAt?: number; startedSend?: unknown }

/** The main thread's prompt cache, from the lifetime each request's `message_start` says it wrote. */
export class ClaudePromptCacheClock {
  current: AgentSessionPromptCacheClock | null = null
  // A kept agent's replayed output arrives now, not when its requests ran: trust Orca's next send.
  private replaying = false

  replayingKeptAgent(): void {
    this.replaying = true
    this.current = null
  }

  observe({ message, observedAt, startedSend }: Frame): void {
    if (startedSend) {
      this.replaying = false
    }
    // The cache held the prompt the reset replaced; compacting streams no request of its own.
    if (claudeContextResetKind(message) && isRootClaudeFrame(message)) {
      this.current = null
      return
    }
    const event = claudeRecord(message.event)
    if (
      message.type === 'stream_event' &&
      event?.type === 'message_delta' &&
      !this.replaying &&
      isRootClaudeFrame(message) &&
      typeof message.session_id === 'string'
    ) {
      // message_start carries an early output count; the response's final one comes here.
      const output = claudeRecord(event.usage)?.output_tokens
      if (typeof output === 'number' && Number.isFinite(output) && output >= 0) {
        finishChatResponseOutput(message.session_id, output)
      }
      return
    }
    const usage = claudeRecord(claudeRecord(event?.message)?.usage)
    if (
      message.type !== 'stream_event' ||
      event?.type !== 'message_start' ||
      this.replaying ||
      !isRootClaudeFrame(message) ||
      !usage
    ) {
      return
    }
    const counts = claudeTokenUsage(usage)
    if (counts && typeof message.session_id === 'string') {
      // Each request's input side, for a bot turn's prompt cache numbers (#50919).
      recordChatResponseUsage(message.session_id, observedAt ?? Date.now(), counts)
    }
    const written = claudeRecord(usage.cache_creation)
    // Any five-minute write bounds the whole prompt; a pure cache read renews the lifetime it read.
    const ttlMs = positiveCount(written?.ephemeral_5m_input_tokens)
      ? 5 * 60_000
      : positiveCount(written?.ephemeral_1h_input_tokens)
        ? 60 * 60_000
        : counts?.cacheReadInputTokens
          ? (this.current?.ttlMs ?? null)
          : null
    this.current =
      ttlMs === null
        ? null
        : {
            // The frame arrives after the request's time to first token.
            requestedAt: (observedAt ?? Date.now()) - positiveCount(message.ttft_ms),
            ttlMs,
            contextTokens: counts ? contextTokensFromUsage(counts) : 0
          }
  }
}
