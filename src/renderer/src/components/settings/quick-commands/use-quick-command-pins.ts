import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  isNativeChatPromptPinned,
  withNativeChatPromptPinned
} from '#shared/native-chat/settings/native-chat-pinned-prompts'
import type { TerminalQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'

// One write at a time, each on top of what is saved: the store skips an answer when another
// settings write has started since, so its list can be a pin behind.
let lastWrite: Promise<void> = Promise.resolve()

/** Which of a host's saved prompts are buttons above the chat's message box, on this device. */
export function useQuickCommandPins(hostId: ExecutionHostId): {
  isPinned: (command: TerminalQuickCommand) => boolean
  onPinnedChange: (command: TerminalQuickCommand, pinned: boolean) => void
} {
  const pins = useAppStoreKey('settings', (settings) => settings?.nativeChatPinnedPrompts)
  return {
    isPinned: ({ id }) => isNativeChatPromptPinned(pins ?? [], { hostId, commandId: id }),
    onPinnedChange: ({ id }, pinned) => {
      lastWrite = lastWrite
        .then(async () => {
          const saved = await window.api.settings.get()
          await useAppStore.getState().updateSettings({
            nativeChatPinnedPrompts: withNativeChatPromptPinned(
              saved.nativeChatPinnedPrompts ?? [],
              { hostId, commandId: id },
              pinned
            )
          })
        })
        .catch((error) => console.error('Failed to save a pinned prompt:', error))
    }
  }
}
