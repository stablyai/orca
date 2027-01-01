import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { isClaudeUsageWaitingForClaude } from '#shared/agent-usage/status-copy/usage-waiting-for-cli'
import { claudeUsageUnavailable } from '../../rate-limits/providers/claude/claude-usage-result'

/** Running System default chats on this host, and whether a token of their own signed them in. */
const chats = new Set<{ ownToken: boolean }>()
let savedLoginUnused = false
let changed: (() => void) | undefined

function settle(): void {
  // Why keep the last answer: the next chat most likely starts the way the last one did.
  if (chats.size > 0) {
    savedLoginUnused = [...chats].every((chat) => chat.ownToken)
  }
  changed?.()
}

export function trackClaudeSystemDefaultChat(ownToken: boolean, ended?: Promise<unknown>): void {
  const chat = { ownToken }
  chats.add(chat)
  settle()
  void ended?.then(() => {
    chats.delete(chat)
    settle()
  })
}

export function onClaudeSavedLoginUseChanged(listener: () => void): void {
  changed = listener
}

/** While every chat brings its own token, no run renews the saved login, so its wait has no end. */
export function withoutEndlessClaudeWait(reading: ProviderRateLimits): ProviderRateLimits {
  if (
    !savedLoginUnused ||
    !isClaudeUsageWaitingForClaude(reading) ||
    reading.usageMetadata?.authProvenance !== 'system' ||
    // Terminals still update these windows whenever Claude runs in one.
    reading.usageMetadata.source === 'live-session'
  ) {
    return reading
  }
  const unavailable = claudeUsageUnavailable()
  return {
    ...unavailable,
    usageMetadata: { ...reading.usageMetadata, ...unavailable.usageMetadata }
  }
}
