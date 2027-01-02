import { translate } from '../../../../i18n/mobile-i18n'
import { mobileAgentSessionWriteNoticeText } from '../../agent-session/agent-session-write-notice-copy'
import type { MobileNativeChatSendErrorReporter } from './use-mobile-native-chat-send-error'

/** A message over the host's size bound, caught before it is sent. */
export function reportMobileMessageTooLong(onError: MobileNativeChatSendErrorReporter): void {
  onError(mobileAgentSessionWriteNoticeText(['messageTooLarge', 'shortenMessage'], translate), {
    sameMessageFails: true
  })
}
