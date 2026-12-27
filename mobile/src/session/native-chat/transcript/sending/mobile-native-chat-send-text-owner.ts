import type { MobileNativeChatSendIntent } from '../../composer/delivery/mobile-native-chat-send'
import { returnCountedMobileNativeChatText } from '../../composer/drafts/mobile-native-chat-draft-store'
import { shownMobileNativeChatDraft } from '../../composer/drafts/mobile-native-chat-draft-table'
import type { MobileNativeChatSendOrigin } from './mobile-native-chat-pending-echo'

type Restore = (
  origin: MobileNativeChatSendOrigin,
  text: string,
  options?: { preserveConversationCommands?: boolean }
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
    /** Only for a send that may have landed; a refused one was never counted. */
    giveBack: (...[origin, text, options]: Parameters<Restore>) => {
      if (restore) {
        returnCountedMobileNativeChatText(
          origin.draftDestination,
          text,
          () => restore(origin, text, options),
          shownMobileNativeChatDraft(origin.draftKey, origin.draftQuestion)
        )
      }
      intent?.onHandBack?.()
    }
  }
}
