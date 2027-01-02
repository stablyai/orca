import { codexPickedSkillText } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  readMobileNativeChatPickedSkills,
  readMobileNativeChatSkillOrigin
} from '../../composer/drafts/mobile-native-chat-draft-store'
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

export function terminalSkillText(
  agent: string | null,
  text: string,
  origin: MobileNativeChatSendOrigin,
  intent: MobileNativeChatSendIntent | undefined
) {
  const skillOrigin =
    intent?.queued?.skillOrigin ??
    readMobileNativeChatSkillOrigin(origin.draftKey, origin.draftQuestion ?? null)
  const wireText =
    agent === 'codex'
      ? codexPickedSkillText(
          text,
          intent?.queued?.skills ?? readMobileNativeChatPickedSkills(origin.draftKey)
        )
      : text
  return { skillOrigin, wireText }
}
