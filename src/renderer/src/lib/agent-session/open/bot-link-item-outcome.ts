import { useEffect } from 'react'
import { useBotLinkItemTarget, useBotLinkPrompt, type BotLinkTarget } from './bot-link-item-target'

/** What became of a jump to an item; `unknown` when it stopped before the chat could tell. A jump
 *  cancelled after its row was found says nothing, so a caller that waits sets its own limit. */
export type BotLinkItemOutcome = 'shown' | 'not_found' | 'unknown'
type Settled = (outcome: BotLinkItemOutcome) => void
type ToldTarget = BotLinkTarget & { settled?: Settled }

/** Links an item as `targetBotLinkItem` does, and tells what became of it. */
export function targetBotLinkItemAndTell(
  sessionId: string,
  itemId: string,
  settled: Settled
): void {
  const target = { sessionId, itemId, settled }
  useBotLinkItemTarget.setState({ target, prompt: target })
}

export function tellBotLinkItem(target: ToldTarget, outcome: BotLinkItemOutcome): void {
  target.settled?.(outcome)
}

/** `useBotLinkPrompt` for the chat that draws the prompt's card: tells once the linked one is drawn. */
export function useToldBotLinkPrompt<T extends { itemId: string }>(
  sessionId: string,
  prompts: readonly T[]
): T | null {
  const prompt = useBotLinkPrompt(sessionId, prompts)
  const settled = useBotLinkItemTarget((state) => {
    const linked: ToldTarget | null = state.prompt
    return linked?.sessionId === sessionId && linked.itemId === prompt?.itemId
      ? linked.settled
      : undefined
  })
  useEffect(() => settled?.('shown'), [settled])
  return prompt
}
