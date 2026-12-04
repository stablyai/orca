import type {
  NativeChatComposerTargetSelection,
  StoredNativeChatComposerDraft
} from './native-chat-composer-draft-storage'

/** Picks with the same choices, in any option order, are the same pick. */
export function sameNativeChatComposerTargetSelection(
  a: NativeChatComposerTargetSelection | undefined,
  b: NativeChatComposerTargetSelection | undefined
): boolean {
  return a === b || canonicalJson(a) === canonicalJson(b)
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, field: unknown) =>
    field && typeof field === 'object' && !Array.isArray(field)
      ? Object.fromEntries(Object.entries(field).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : field
  )
}

/** Another window's save keeps this window's pick object when the pick is unchanged, so a
 *  text-only save never re-renders the chat. */
export function withKeptPickIdentity(
  kept: NativeChatComposerTargetSelection | undefined,
  saved: StoredNativeChatComposerDraft | null
): StoredNativeChatComposerDraft | null {
  return saved?.targetSelection &&
    sameNativeChatComposerTargetSelection(kept, saved.targetSelection)
    ? { ...saved, targetSelection: kept }
    : saved
}
