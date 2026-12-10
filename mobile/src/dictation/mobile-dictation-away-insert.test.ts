import { expect, it, vi } from 'vitest'
import { MOBILE_NATIVE_CHAT_ASK_SCOPE_PREFIX } from '../session/native-chat/composer/drafts/mobile-native-chat-text-destinations'
import { editMobileNativeChatDraft } from '../session/native-chat/composer/drafts/mobile-native-chat-draft-store'
import { insertMobileDictationAway } from './mobile-dictation-away-insert'

vi.mock('../session/native-chat/composer/drafts/mobile-native-chat-draft-store', () => ({
  editMobileNativeChatDraft: vi.fn()
}))

it('refuses a question card answer left behind, so the words go to the clipboard, not a chat draft', async () => {
  const target = { field: 'chat', scope: `${MOBILE_NATIVE_CHAT_ASK_SCOPE_PREFIX}r1` } as const
  await expect(insertMobileDictationAway({ client: null, target }, 'words')).resolves.toBe(false)
  expect(editMobileNativeChatDraft).not.toHaveBeenCalled()
})
