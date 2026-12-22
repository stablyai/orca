import { appendReturnedDraftText } from '../../../../../../src/shared/native-chat/input/drafts/returned-draft-text'
import { closeMobileNativeChatEditInputs } from './mobile-native-chat-draft-inputs'
import { saveMobileNativeChatDraft } from './mobile-native-chat-draft-persistence'
import {
  readMobileNativeChatDraftText,
  setMobileNativeChatDraftText
} from './mobile-native-chat-draft-store'

/** Hands everything waiting in one chat's composer to another's, uploads still on their way included. */
export function moveMobileNativeChatDraft(from: string, to: string): void {
  const text = readMobileNativeChatDraftText(from)
  setMobileNativeChatDraftText(to, (current) => appendReturnedDraftText(current, text))
  closeMobileNativeChatEditInputs(from, to)
  setMobileNativeChatDraftText(from, '')
  saveMobileNativeChatDraft(from, 'immediate')
}
