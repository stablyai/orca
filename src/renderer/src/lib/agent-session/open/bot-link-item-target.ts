import { create } from 'zustand'

/** Without an item: the chat's newest output. `asyncItemId` is the async question row to open. */
export type BotLinkTarget = { sessionId: string; itemId?: string; asyncItemId?: string }

/** Scroll once; the selected pending prompt stays selected until it resolves. */
export const useBotLinkItemTarget = create<{
  target: BotLinkTarget | null
  /** Without an item: that chat's first pending prompt. */
  prompt: BotLinkTarget | null
}>()(() => ({ target: null, prompt: null }))

let manualSelectionGeneration = 0

/** A member picked by hand in the group dock invalidates pending async jumps. */
export function markBotLinkManualSelection(): void {
  manualSelectionGeneration += 1
}

export function botLinkManualSelectionGeneration(): number {
  return manualSelectionGeneration
}

export function targetBotLinkItem(sessionId: string, itemId?: string): void {
  const target = itemId ? { sessionId, itemId } : null
  useBotLinkItemTarget.setState({ target, prompt: target })
}

/** Selects the chat's pending prompt, without scrolling to it. */
export function selectBotLinkPrompt(
  sessionId: string,
  itemId?: string,
  asyncItemId?: string
): BotLinkTarget {
  const prompt: BotLinkTarget = {
    sessionId,
    itemId,
    ...(asyncItemId === undefined ? {} : { asyncItemId })
  }
  useBotLinkItemTarget.setState({ prompt })
  return prompt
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

/** Clears a selected prompt's one-shot async question jump, keeping the prompt selected. */
export function consumeBotLinkPromptAsync(target: BotLinkTarget): BotLinkTarget | null {
  if (useBotLinkItemTarget.getState().prompt !== target || target.asyncItemId === undefined) {
    return null
  }
  const prompt = { sessionId: target.sessionId, itemId: target.itemId }
  useBotLinkItemTarget.setState({ prompt })
  return prompt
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
