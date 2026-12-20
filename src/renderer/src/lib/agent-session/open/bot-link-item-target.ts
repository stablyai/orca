import { create } from 'zustand'

export type BotLinkItemTarget = { sessionId: string; itemId: string }
/** What became of a jump to an item; `unknown` when it stopped before the chat could tell. A jump
 *  cancelled after its row was found says nothing, so a caller that waits sets its own limit. */
export type BotLinkItemOutcome = 'shown' | 'not_found' | 'unknown'
/** Without an item: the chat's newest output. */
export type BotLinkTarget = {
  sessionId: string
  itemId?: string
  settled?: (outcome: BotLinkItemOutcome) => void
}

/** Scroll once; the selected pending prompt stays selected until it resolves. */
export const useBotLinkItemTarget = create<{
  target: BotLinkTarget | null
  prompt: BotLinkItemTarget | null
}>()(() => ({ target: null, prompt: null }))

export function targetBotLinkItem(
  sessionId: string,
  itemId?: string,
  settled?: BotLinkTarget['settled']
): void {
  const prompt = itemId ? { sessionId, itemId } : null
  const target = prompt && settled ? { ...prompt, settled } : prompt
  useBotLinkItemTarget.setState({ target, prompt })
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
