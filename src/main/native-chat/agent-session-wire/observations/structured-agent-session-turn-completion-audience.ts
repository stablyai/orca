/** Who hears an edge: everyone; only clients that don't take prompts (`legacy`) or only those
 *  that do; or only those that hear held ends, or every reply; or, for a prompt raised together with an announced one,
 *  only those that hear each prompt. */
export type TurnCompletionAudience =
  | 'all'
  | 'legacy'
  | 'prompt-aware'
  | 'held-aware'
  | 'reopened'
  | 'raised-together'
  | 'every-reply'

export function hearsTurnCompletionEdge(
  subscriber: {
    includePrompts?: boolean
    includeHeld?: boolean
    includeReopened?: boolean
    includeRaisedTogether?: boolean
    onReplyWaits?: unknown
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
    case 'reopened':
      return subscriber.includeReopened === true
    case 'raised-together':
      return subscriber.includeRaisedTogether === true
    case 'every-reply':
      return subscriber.onReplyWaits !== undefined
  }
}
