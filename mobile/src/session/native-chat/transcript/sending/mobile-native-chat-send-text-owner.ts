import type { MobileNativeChatSendIntent } from '../../composer/delivery/mobile-native-chat-send'
import { returnMobileNativeChatDraftAttachments } from '../../composer/drafts/mobile-native-chat-draft-inputs'
import type { MobileNativeChatReturnedSend } from '../../composer/drafts/mobile-native-chat-draft-store'
import type { MobileNativeChatSendOrigin } from './mobile-native-chat-pending-echo'

type Restore = (
  origin: MobileNativeChatSendOrigin,
  text: string,
  returned: MobileNativeChatReturnedSend
) => void

/** Who gets a send's text back if it doesn't land: the composer for a typed send, its queue for a queued one. */
export function nativeChatSendTextOwner(
  intent: MobileNativeChatSendIntent | undefined,
  restore: Restore | null
) {
  return {
    // Text that lives nowhere else is saved in flight and handed back.
    owned: restore !== null || intent?.queued !== undefined,
    skillOrigin: intent?.queued?.skillOrigin,
    giveBack: (...[origin, text, returned]: Parameters<Restore>) => {
      const { images = [], files = [] } = intent?.carried ?? {}
      restore?.(
        origin,
        returnMobileNativeChatDraftAttachments(origin.draftDestination, images, files, text),
        returned
      )
      intent?.onHandBack?.()
    }
  }
}
