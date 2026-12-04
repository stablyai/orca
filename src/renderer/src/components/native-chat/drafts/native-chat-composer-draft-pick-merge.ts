import type { NativeChatComposerTargetSelection } from './native-chat-composer-draft-storage'
import {
  installNativeChatDraftRecord,
  notifyScope,
  records
} from './native-chat-composer-draft-memory'

export function sameNativeChatComposerTargetSelection(
  a: NativeChatComposerTargetSelection | undefined,
  b: NativeChatComposerTargetSelection | undefined
): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b)
}

/** A pick saved elsewhere joins a draft with unsaved local text; the text stays this window's.
 *  True when the pick changed, so the caller saves it with that text. */
export function adoptSavedNativeChatComposerPick(
  scopeKey: string,
  pick: NativeChatComposerTargetSelection | undefined
): boolean {
  const local = records.get(scopeKey)
  if (sameNativeChatComposerTargetSelection(local?.targetSelection, pick)) {
    return false
  }
  const { targetSelection: _replaced, ...rest } = local ?? { text: '', images: [], savedAt: 0 }
  installNativeChatDraftRecord(scopeKey, { ...rest, ...(pick ? { targetSelection: pick } : {}) })
  notifyScope(scopeKey)
  return true
}
