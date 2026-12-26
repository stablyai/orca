import { expect, it } from 'vitest'
import {
  clearMobileNativeChatDraftForSend,
  editMobileNativeChatDraft,
  readMobileNativeChatDraftEditGeneration,
  readMobileNativeChatDraftText,
  setMobileNativeChatDraftText
} from './mobile-native-chat-draft-store'
import {
  answerInMobileNativeChatBox,
  readMobileNativeChatDraft
} from './mobile-native-chat-draft-table'

const chat = 'host\0workspace\0tab'

it('never mixes an answer with the words the chat holds', () => {
  const closeUntouched = answerInMobileNativeChatBox(chat, 'first')
  closeUntouched()
  // A record here would outrank the chat's words still loading from disk.
  expect(readMobileNativeChatDraft(chat, null)).toBeUndefined()

  editMobileNativeChatDraft(chat, 'to the chat')
  const chatEdits = readMobileNativeChatDraftEditGeneration(chat)
  const closeFirst = answerInMobileNativeChatBox(chat, 'first')
  expect(readMobileNativeChatDraftText(chat)).toBe('')
  editMobileNativeChatDraft(chat, 'to the question')
  const answerEdits = readMobileNativeChatDraftEditGeneration(chat)

  // A chat message that goes out, or comes back refused, while the box holds an answer.
  clearMobileNativeChatDraftForSend(chat, chatEdits, 'to the chat')
  expect(readMobileNativeChatDraft(chat, null)?.text).toBe('')
  setMobileNativeChatDraftText(chat, 'refused')
  expect(readMobileNativeChatDraftText(chat)).toBe('to the question')

  closeFirst()
  expect(readMobileNativeChatDraftText(chat)).toBe('refused')
  // A send confirmed after the answer lost the box leaves the words added since.
  editMobileNativeChatDraft(chat, (text) => `${text}, spoken`, 'first')
  clearMobileNativeChatDraftForSend(chat, answerEdits, 'to the question', 'first')
  expect(readMobileNativeChatDraft(chat, 'first')?.text).toBe('to the question, spoken')
  expect(readMobileNativeChatDraftText(chat)).toBe('refused')

  const closeSecond = answerInMobileNativeChatBox(chat, 'second')
  expect(readMobileNativeChatDraftText(chat)).toBe('')
  closeSecond()
  answerInMobileNativeChatBox(chat, 'first')
  expect(readMobileNativeChatDraftText(chat)).toBe('to the question, spoken')
})
