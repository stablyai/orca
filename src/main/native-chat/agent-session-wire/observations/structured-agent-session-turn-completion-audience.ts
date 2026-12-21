/** Who hears an edge: everyone; only clients that don't take prompts (`legacy`) or only those
 *  that do; or only those that hear held ends. */
export type TurnCompletionAudience =
  | 'all'
  | 'legacy'
  | 'prompt-aware'
  | 'held-aware'
  | 'bot-replies'

export function hearsTurnCompletionEdge(
  subscriber: { includePrompts?: boolean; includeHeld?: boolean; includeBotReplies?: boolean },
  audience: TurnCompletionAudience
): boolean {
  switch (audience) {
    case 'all':
      return true
    case 'legacy':
      return subscriber.includePrompts !== true
    case 'prompt-aware':
      return subscriber.includePrompts === true
    case 'bot-replies':
      return subscriber.includePrompts === true && subscriber.includeBotReplies === true
    case 'held-aware':
      return subscriber.includeHeld === true
  }
}
