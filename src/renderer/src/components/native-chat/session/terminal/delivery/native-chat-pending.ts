import type { NativeChatMessage } from '../../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatLaunchPrompt } from '@/lib/agent-session/launch/prompt/native-chat-launch-prompt'
import { normalizeNativeChatPendingText } from '../../../../../../../shared/native-chat/transcript/pending-sends/native-chat-pending-occurrence'
import { normalizedNativeChatUserMessageText } from '../../../../../../../shared/native-chat/transcript/images/native-chat-image-transcript-markers'
import { skillInvocationTexts } from '../../../../../../../shared/native-chat/transcript/messages/native-chat-command-envelope'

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
