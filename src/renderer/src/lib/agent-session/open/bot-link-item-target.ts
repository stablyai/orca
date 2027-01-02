import { create } from 'zustand'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { openNativeChatSubagent } from '@/lib/agent-session/navigation/native-chat-open-subagent'

/** Without an item or mail: the chat's newest output. */
export type BotLinkTarget = { sessionId: string; itemId?: string; mailId?: string }

/** Scroll once; the selected pending prompt stays selected until it resolves. */
export const useBotLinkItemTarget = create<{
  target: BotLinkTarget | null
  /** Without an item: that chat's first pending prompt. */
  prompt: BotLinkTarget | null
}>()(() => ({ target: null, prompt: null }))

export function targetBotLinkItem(sessionId: string, itemId?: string): void {
  const target = itemId ? { sessionId, itemId } : null
  useBotLinkItemTarget.setState({ target, prompt: target })
}

/** Selects the chat's pending prompt, without scrolling to it. */
export function selectBotLinkPrompt(sessionId: string, itemId?: string): void {
  useBotLinkItemTarget.setState({ prompt: { sessionId, itemId } })
}

/** The message that delivered an orchestration message, by that message's own id, keeping any
 *  selected prompt. */
export function targetChatMail(sessionId: string, mailId: string): void {
  // Close any open subagent sheet so the main transcript reveals the linked message now.
  openNativeChatSubagent(chatPaneKey(sessionId), null)
  useBotLinkItemTarget.setState({ target: { sessionId, mailId } })
}

/** Back to the chat's newest output, keeping any selected prompt. */
export function targetBotChatLatest(sessionId: string): void {
  useBotLinkItemTarget.setState({ target: { sessionId } })
}

export function consumeBotLinkItem(target: BotLinkTarget): void {
  if (useBotLinkItemTarget.getState().target === target) {
    useBotLinkItemTarget.setState({ target: null })
  }
}

export function useBotLinkPrompt<T extends { itemId: string }>(
  sessionId: string,
  prompts: readonly T[]
): T | null {
  // Only this chat's selection re-renders it; another chat's Open leaves it be.
  const itemId = useBotLinkItemTarget((state) =>
    state.prompt?.sessionId === sessionId ? state.prompt.itemId : undefined
  )
  return prompts.find((item) => item.itemId === itemId) ?? prompts[0] ?? null
}
