import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  normalizeNativeChatAppearanceSettings,
  type NativeChatAppearanceSettings
} from '../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { useAppStore } from '../../../store/index'
import { dismissResetUndo } from '../../reset-with-undo/reset-undo-toast'

/** The chat appearance Reset's Undo; any other write that changes the appearance retires it. */
export const NATIVE_CHAT_APPEARANCE_RESET_KEY = 'chat-appearance'

type AppearanceChange = (
  current: NativeChatAppearanceSettings | undefined
) => NativeChatAppearanceSettings | undefined
type PersistAppearance = (updates: Partial<GlobalSettings>) => void | Promise<void>

export function sameNativeChatAppearance(
  left: NativeChatAppearanceSettings | undefined,
  right: NativeChatAppearanceSettings | undefined
): boolean {
  const leftEntries = Object.entries(left ?? {})
  const rightEntries = Object.entries(right ?? {})
  const rightValues = new Map(rightEntries)
  return (
    leftEntries.length === rightEntries.length &&
    leftEntries.every(
      ([key, value]) => rightValues.has(key) && Object.is(value, rightValues.get(key))
    )
  )
}

let appearanceWrite = Promise.resolve(true)

/** Resolves false when nothing was saved: no settings yet, or `persist` rejected. */
export function writeNativeChatAppearance(
  change: AppearanceChange,
  persist?: PersistAppearance,
  { isReset = false }: { isReset?: boolean } = {}
): Promise<boolean> {
  appearanceWrite = appearanceWrite
    .then(async () => {
      const { settings, updateSettings } = useAppStore.getState()
      if (!settings) {
        return false
      }
      const current = normalizeNativeChatAppearanceSettings(settings.nativeChatAppearance)
      const next = normalizeNativeChatAppearanceSettings(change(current))
      if (sameNativeChatAppearance(current, next)) {
        return true
      }
      await (persist ?? updateSettings)({ nativeChatAppearance: next })
      if (!isReset) {
        // E.g. a chat zoom shortcut: undoing the reset now would discard this change.
        dismissResetUndo(NATIVE_CHAT_APPEARANCE_RESET_KEY)
      }
      return true
    })
    .catch((error) => {
      console.error('Failed to update chat appearance:', error)
      return false
    })
  return appearanceWrite
}
