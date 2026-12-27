import { expect, it } from 'vitest'
import {
  clearMobileNativeChatDraftForSend,
  editMobileNativeChatDraft,
  readMobileNativeChatDraftEditGeneration,
  readMobileNativeChatDraftText,
  returnMobileNativeChatInFlightSend,
  setMobileNativeChatDraftText
} from './mobile-native-chat-draft-store'
import {
  answerInMobileNativeChatBox,
  readMobileNativeChatDraft
} from './mobile-native-chat-draft-table'

import {
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs
} from './mobile-native-chat-draft-inputs'
import { beginMobileNativeChatInFlightSend } from '../delivery/mobile-native-chat-in-flight-sends'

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

it('takes the outgoing photo before delivery and restores only that photo after a lost reply', () => {
  const scope = 'host\0workspace\0photo-send'
  const destination = mobileNativeChatDraftDestination(scope)
  const sent = { id: 'sent', path: '/tmp/sent.png', previewUri: 'file:///sent.png' }
  const next = { id: 'next', path: '/tmp/next.png', previewUri: 'file:///next.png' }
  const imagePaths = () => readMobileNativeChatDraftInputs(scope).images.map((image) => image.path)
  editMobileNativeChatDraft(scope, 'describe this')
  updateMobileNativeChatDraftInputs(destination, (draft) => ({ ...draft, images: [sent] }))
  const editGeneration = readMobileNativeChatDraftEditGeneration(scope)
  clearMobileNativeChatDraftForSend(destination, editGeneration, 'describe this')
  const id = beginMobileNativeChatInFlightSend(
    {
      draftKey: scope,
      draftDestination: destination,
      draftEditGeneration: editGeneration,
      pendingKey: null,
      normalizedText: 'describe this',
      boundary: {},
      sentAt: 0
    },
    'structured',
    'describe this',
    { clientMessageId: 'photo-send', intent: { carried: { images: [sent], files: [] } } }
  )!
  expect(readMobileNativeChatDraftText(scope)).toBe('')
  expect(imagePaths()).toEqual([])

  editMobileNativeChatDraft(scope, 'new draft')
  updateMobileNativeChatDraftInputs(destination, (draft) => ({ ...draft, images: [next] }))
  expect(returnMobileNativeChatInFlightSend(id)).toBe(true)
  expect(readMobileNativeChatDraftText(scope)).toContain('new draft')
  expect(readMobileNativeChatDraftText(scope)).toContain('describe this')
  expect(imagePaths()).toEqual(['/tmp/next.png', '/tmp/sent.png'])
  expect(returnMobileNativeChatInFlightSend(id)).toBe(false)
  expect(imagePaths()).toEqual(['/tmp/next.png', '/tmp/sent.png'])
})
