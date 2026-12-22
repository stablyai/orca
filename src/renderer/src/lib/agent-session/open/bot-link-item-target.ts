import { create } from 'zustand'

export type BotLinkItemTarget = { sessionId: string; itemId: string }
/** Without an item or mail: the chat's newest output. */
export type BotLinkTarget = { sessionId: string; itemId?: string; mailId?: string }

/** Scroll once; the selected pending prompt stays selected until it resolves. */
export const useBotLinkItemTarget = create<{
  target: BotLinkTarget | null
  prompt: BotLinkItemTarget | null
}>()(() => ({ target: null, prompt: null }))

export function targetBotLinkItem(sessionId: string, itemId?: string): void {
  const target = itemId ? { sessionId, itemId } : null
  useBotLinkItemTarget.setState({ target, prompt: target })
}

/** The message that delivered an orchestration message, by that message's own id, keeping any
 *  selected prompt. */
export function targetChatMail(sessionId: string, mailId: string): void {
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
  const target = useBotLinkItemTarget((state) => state.prompt)
  return (
    (target?.sessionId === sessionId
      ? prompts.find((item) => item.itemId === target.itemId)
      : null) ??
    prompts[0] ??
    null
  )
}
