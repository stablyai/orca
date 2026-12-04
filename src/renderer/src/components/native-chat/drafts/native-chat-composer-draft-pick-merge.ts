import type { NativeChatComposerTargetSelection } from './native-chat-composer-draft-storage'
import { isAgentSessionProviderSwitchReleased } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  installNativeChatDraftRecord,
  notifyScope,
  records
} from './native-chat-composer-draft-memory'

export function sameNativeChatComposerTargetSelection(
  a: NativeChatComposerTargetSelection | undefined,
  b: NativeChatComposerTargetSelection | undefined
): boolean {
  return a === b || canonicalJson(a) === canonicalJson(b)
}

// Options picked in a different order are the same pick.
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, field: unknown) =>
    field && typeof field === 'object' && !Array.isArray(field)
      ? Object.fromEntries(Object.entries(field).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : field
  )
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

/** The pick each scope last held in storage, so a newer local pick is never replaced by an older one. */
export const savedPicks = new Map<
  string,
  { readonly pick?: NativeChatComposerTargetSelection; readonly at: number }
>()

export function rememberSavedPick(
  scopeKey: string,
  pick: NativeChatComposerTargetSelection | undefined,
  at: number
): void {
  if (isAgentSessionProviderSwitchReleased()) {
    savedPicks.set(scopeKey, { ...(pick ? { pick } : {}), at })
  }
}
