import { expect, it } from 'vitest'
import {
  editMobileNativeChatDraft,
  readMobileNativeChatDraftText,
  setMobileNativeChatDraftText
} from './mobile-native-chat-draft-store'
import {
  answerInMobileNativeChatBox,
  readMobileNativeChatOwnDraft
} from './mobile-native-chat-draft-table'

it('never mixes an answer with the words the chat holds', () => {
  const chat = 'host\0workspace\0tab'
  editMobileNativeChatDraft(chat, 'to the chat')

  const closeFirst = answerInMobileNativeChatBox(chat, 'first')
  expect(readMobileNativeChatDraftText(chat)).toBe('')
  editMobileNativeChatDraft(chat, 'to the question')
  // What is saved to disk, and what a chat message sent earlier comes back to if it is refused.
  setMobileNativeChatDraftText(chat, (text) => `${text}, refused`)
  expect(readMobileNativeChatDraftText(chat)).toBe('to the question')
  expect(readMobileNativeChatOwnDraft(chat)?.text).toBe('to the chat, refused')

  closeFirst()
  const closeSecond = answerInMobileNativeChatBox(chat, 'second')
  expect(readMobileNativeChatDraftText(chat)).toBe('')
  closeSecond()
  closeFirst()
  expect(readMobileNativeChatDraftText(chat)).toBe('to the chat, refused')

  answerInMobileNativeChatBox(chat, 'first')
  expect(readMobileNativeChatDraftText(chat)).toBe('to the question')
})
