import type { MobileNativeChatSendIntent } from '../../composer/delivery/mobile-native-chat-send'
import type { MobileNativeChatSendOrigin } from './mobile-native-chat-pending-echo'

export type MobileNativeChatRestoreDraft = (
  origin: MobileNativeChatSendOrigin,
  text: string,
  options?: { preserveConversationCommands?: boolean }
) => void

/** Who gets a send's text back if it doesn't land: the composer for a typed send, its queue for a queued one. */
export function nativeChatSendTextOwner(
  intent: MobileNativeChatSendIntent | undefined,
  restore: MobileNativeChatRestoreDraft | null
) {
  return {
    // Text that lives nowhere else is saved in flight and handed back.
    owned: restore !== null || intent?.queued !== undefined,
    skillOrigin: intent?.queued?.skillOrigin,
    giveBack: (...args: Parameters<MobileNativeChatRestoreDraft>) => {
      restore?.(...args)
      intent?.onHandBack?.()
    }
  }
}
