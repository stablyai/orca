import { useRef, type RefObject } from 'react'
import { useMobileNativeChatDraftHasText } from '../drafts/mobile-native-chat-draft-store'
import type { MobileNativeChatSendProps } from '../MobileNativeChatComposer'
import type { MobileNativeChatFailedSend } from './use-mobile-native-chat-send-error'

/** The composer's send, which says when it handed the draft back, and the way to press it again. */
export function useMobileNativeChatSendAgain(
  send: MobileNativeChatSendProps['onSend'],
  draft: { key: string | null; hasAttachments: boolean },
  failed: MobileNativeChatFailedSend | undefined
): {
  composer: { onSend: MobileNativeChatSendProps['onSend']; sendRef: RefObject<(() => void) | null> }
  /** Absent with no failed draft to send. */
  sendAgain: (() => void) | undefined
} {
  const sendRef = useRef<() => void>(null)
  const hasText = useMobileNativeChatDraftHasText(draft.key)
  const onSend: MobileNativeChatSendProps['onSend'] = async (text, intent) => {
    const accepted = await send(text, intent)
    if (!accepted) {
      failed?.keepUnsent()
    }
    return accepted
  }
  const offered = failed?.unsent === true && (hasText || draft.hasAttachments)
  return {
    composer: { onSend, sendRef },
    sendAgain: offered ? () => sendRef.current?.() : undefined
  }
}
