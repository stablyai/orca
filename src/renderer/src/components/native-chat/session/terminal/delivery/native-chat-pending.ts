import type { NativeChatMessage } from '../../../../../../../shared/native-chat/native-chat-types'
import { setBoundedScopeCacheEntry } from '../../../../../../../shared/native-chat/input/composer/native-chat-scope-cache'
import {
  NATIVE_CHAT_PENDING_SEND_LIMIT,
  type NativeChatPendingSend
} from '../../../../../../../shared/native-chat/transcript/pending-sends/native-chat-pending-sends'
import type { NativeChatLaunchPrompt } from '@/lib/agent-session/launch/prompt/native-chat-launch-prompt'
import {
  assignNativeChatPendingOccurrence,
  normalizeNativeChatPendingText,
  nativeChatPendingContentKey
} from '../../../../../../../shared/native-chat/transcript/pending-sends/native-chat-pending-occurrence'
import { normalizedNativeChatUserMessageText } from '../../../../../../../shared/native-chat/transcript/images/native-chat-image-transcript-markers'
import { skillInvocationTexts } from '../../../../../../../shared/native-chat/transcript/messages/native-chat-command-envelope'

export type NativeChatPendingSendScope = {
  paneKey: string
  agent: string
}

const pendingSendCache = new Map<string, NativeChatPendingSend[]>()
let pendingSendCounter = 0

function pendingSendScopeKey(scope: NativeChatPendingSendScope): string {
  return `${scope.paneKey}\0${scope.agent}`
}

export function readPendingSendCache(scope: NativeChatPendingSendScope): NativeChatPendingSend[] {
  return [...(pendingSendCache.get(pendingSendScopeKey(scope)) ?? [])]
}

export function writePendingSendCache(
  scope: NativeChatPendingSendScope,
  pending: NativeChatPendingSend[]
): NativeChatPendingSend[] {
  const next = pending.slice(-NATIVE_CHAT_PENDING_SEND_LIMIT)
  const key = pendingSendScopeKey(scope)
  if (next.length === 0) {
    pendingSendCache.delete(key)
  } else {
    // Bound abandoned-send scope keys too; crash/early close can bypass normal empty-drain cleanup.
    setBoundedScopeCacheEntry(pendingSendCache, key, next)
  }
  return [...next]
}

export function appendPendingSendCache(
  scope: NativeChatPendingSendScope,
  entry: NativeChatPendingSend
): NativeChatPendingSend[] {
  const contentKey = nativeChatPendingContentKey(entry)
  // Why: a resend replaces its failed copy; kept, that copy would claim the resend's row and pin it.
  const existing = readPendingSendCache(scope).filter(
    (candidate) => !candidate.delivery || nativeChatPendingContentKey(candidate) !== contentKey
  )
  const next = assignNativeChatPendingOccurrence(existing, entry)
  return writePendingSendCache(scope, [...existing, next])
}

function launchPromptLanded(
  entry: NativeChatLaunchPrompt,
  messages: readonly NativeChatMessage[],
  requireReply: boolean
): boolean {
  const text = normalizeNativeChatPendingText(entry.text)
  let ready = !requireReply
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!
    if (message.timestamp !== null && message.timestamp < entry.createdAt) {
      continue
    }
    if (message.role !== 'user') {
      ready = true
    } else if (ready && text) {
      const row = normalizedNativeChatUserMessageText(message)
      const invocation = skillInvocationTexts(message, row)
      if (invocation ? invocation.includes(text) : !message.skillInvocation && row === text) {
        return true
      }
    }
  }
  return false
}

// Synthetic launch ids never match real turns; reconcile normalized user text instead.
export function launchPromptAsMessage(
  entry: NativeChatLaunchPrompt | null,
  existingMessages: NativeChatMessage[] = []
): NativeChatMessage | null {
  if (!entry || launchPromptLanded(entry, existingMessages, false)) {
    return null
  }
  return {
    id: `launch-pending:${entry.tabId}`,
    role: 'user' as const,
    blocks: entry.text.trim().length > 0 ? [{ type: 'text' as const, text: entry.text }] : [],
    timestamp: entry.createdAt,
    source: 'scrape' as const
  }
}

// Wait for a later non-user turn to avoid a first-turn flash before the transcript catches up.
export function shouldPruneLaunchPrompt(
  entry: NativeChatLaunchPrompt,
  messages: NativeChatMessage[]
): boolean {
  return launchPromptLanded(entry, messages, true)
}

export function nextNativeChatPendingSendId(now = Date.now()): string {
  pendingSendCounter += 1
  return `${now}-${pendingSendCounter}`
}
