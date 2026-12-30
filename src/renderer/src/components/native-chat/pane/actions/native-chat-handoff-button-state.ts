type NativeChatHandOffButtonInput = { available: boolean; preparing: boolean }

/** Null hides the action; otherwise the button is disabled while context is prepared. */
export function nativeChatHandOffButtonState(
  handOff: NativeChatHandOffButtonInput | undefined
): { disabled: boolean } | null {
  return handOff?.available ? { disabled: handOff.preparing } : null
}
