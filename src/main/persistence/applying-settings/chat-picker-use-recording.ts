import {
  nativeChatPickerUseKey,
  normalizeNativeChatPickerUses,
  recordNativeChatPickerUse,
  type NativeChatPickerUse,
  type NativeChatPickerUseTarget
} from '#shared/native-chat/input/composer/native-chat-picker-uses'
import { nativeChatPickerTopLimit } from '#shared/native-chat/settings/native-chat-appearance-settings'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'

/** `limit` is the rows the `/` menu's Top section shows; 0 when it is off. */
export type ChatPickerUses = { limit: number; uses: NativeChatPickerUse[] }

export type ChatPickerUseOperations = {
  state: PersistedState
  scheduleSave: (domains: readonly string[]) => void
}

export function readChatPickerUses(state: PersistedState): ChatPickerUses {
  return {
    limit: nativeChatPickerTopLimit(state.settings),
    uses: normalizeNativeChatPickerUses(state.ui?.chatPickerUses)
  }
}

/** Counts only while the Top section is on. Windows are not notified: only an opening menu reads it. */
export function recordChatPickerUse(
  { state, scheduleSave }: ChatPickerUseOperations,
  target: NativeChatPickerUseTarget
): ChatPickerUses {
  if (nativeChatPickerTopLimit(state.settings) > 0) {
    const key = nativeChatPickerUseKey(target)
    state.ui = {
      ...state.ui,
      chatPickerUses: recordNativeChatPickerUse(state.ui?.chatPickerUses, key, Date.now())
    }
    scheduleSave(['ui'])
  }
  return readChatPickerUses(state)
}

export function clearChatPickerUses({ state, scheduleSave }: ChatPickerUseOperations): void {
  state.ui = { ...state.ui, chatPickerUses: [] }
  scheduleSave(['ui'])
}
