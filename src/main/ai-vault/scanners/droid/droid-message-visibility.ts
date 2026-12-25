/** Droid stores hook runs and notices as `user_only` and the context it injects as `llm_only`;
 *  neither is a conversation turn. */
export function isDroidHiddenVisibility(value: unknown): boolean {
  return value === 'user_only' || value === 'llm_only'
}
