import { create } from 'zustand'

export type BotLinkItemTarget = { sessionId: string; itemId: string }
/** Without an item: the chat's newest output. */
export type BotLinkTarget = { sessionId: string; itemId?: string; answerScope?: string }

/** Scroll once; the selected pending prompt stays selected until it resolves. */
export const useBotLinkItemTarget = create<{
  target: BotLinkTarget | null
  prompt: BotLinkItemTarget | null
}>()(() => ({ target: null, prompt: null }))

export function targetBotLinkItem(sessionId: string, itemId?: string): void {
  const target = itemId ? { sessionId, itemId } : null
  useBotLinkItemTarget.setState({ target, prompt: target })
}

/** Scroll once to a row of the chat, leaving any selected prompt as it is. */
export function targetBotChatRow(sessionId: string, itemId: string, answerScope: string): void {
  useBotLinkItemTarget.setState({ target: { sessionId, itemId, answerScope } })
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
  const target = useBotLinkItemTarget((state) => state.prompt)
  return (
    (target?.sessionId === sessionId
      ? prompts.find((item) => item.itemId === target.itemId)
      : null) ??
    prompts[0] ??
    null
  )
}
