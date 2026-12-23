/** Who hears an edge: everyone; only clients that don't take prompts (`legacy`) or only those
 *  that do; or only those that hear held ends, or every reply as it ends. */
export type TurnCompletionAudience =
  | 'all'
  | 'legacy'
  | 'prompt-aware'
  | 'held-aware'
  | 'every-reply'

export function hearsTurnCompletionEdge(
  subscriber: {
    includePrompts?: boolean
    includeHeld?: boolean
    includeEveryReply?: boolean
  },
  audience: TurnCompletionAudience
): boolean {
  switch (audience) {
    case 'all':
      return true
    case 'legacy':
      return subscriber.includePrompts !== true
    case 'prompt-aware':
      return subscriber.includePrompts === true
    case 'held-aware':
      return subscriber.includeHeld === true
    case 'every-reply':
      return subscriber.includeEveryReply === true
  }
}
