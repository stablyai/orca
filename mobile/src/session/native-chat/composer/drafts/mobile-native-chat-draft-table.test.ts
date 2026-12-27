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
  returnMobileNativeChatDraftImages,
  updateMobileNativeChatDraftInputs
} from './mobile-native-chat-draft-inputs'
import {
  beginMobileNativeChatInFlightSend,
  countMobileNativeChatDraftImagesWithRecoverableSends,
  settleMobileNativeChatInFlightSend
} from '../delivery/mobile-native-chat-in-flight-sends'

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
  editMobileNativeChatDraft(scope, 'describe [Image #1]')
  updateMobileNativeChatDraftInputs(destination, (draft) => ({ ...draft, images: [sent] }))
  const editGeneration = readMobileNativeChatDraftEditGeneration(scope)
  clearMobileNativeChatDraftForSend(destination, editGeneration, 'describe [Image #1]')
  const id = beginMobileNativeChatInFlightSend(
    {
      draftKey: scope,
      draftDestination: destination,
      draftEditGeneration: editGeneration,
      pendingKey: null,
      normalizedText: 'describe [Image #1]',
      boundary: {},
      sentAt: 0
    },
    'structured',
    'describe [Image #1]',
    { clientMessageId: 'photo-send', intent: { carried: { images: [sent], files: [] } } }
  )!
  expect(readMobileNativeChatDraftText(scope)).toBe('')
  expect(imagePaths()).toEqual([])

  editMobileNativeChatDraft(scope, 'new draft [Image #1]')
  updateMobileNativeChatDraftInputs(destination, (draft) => ({ ...draft, images: [next] }))
  expect(returnMobileNativeChatInFlightSend(id)).toBe(true)
  expect(readMobileNativeChatDraftText(scope)).toBe('new draft [Image #1]\n\ndescribe [Image #2]')
  expect(imagePaths()).toEqual(['/tmp/next.png', '/tmp/sent.png'])
  expect(returnMobileNativeChatInFlightSend(id)).toBe(false)
  expect(imagePaths()).toEqual(['/tmp/next.png', '/tmp/sent.png'])
})

it('reserves a full pending photo batch only in its own composer until delivery settles', () => {
  const scope = 'host\0workspace\0full-photo-send'
  const draftDestination = mobileNativeChatDraftDestination(scope)
  const images = Array.from({ length: 20 }, (_, index) => ({
    id: `image-${index}`,
    path: `/tmp/image-${index}.png`,
    previewUri: ''
  }))
  updateMobileNativeChatDraftInputs(draftDestination, (draft) => ({ ...draft, images }))
  const id = beginMobileNativeChatInFlightSend(
    {
      draftKey: scope,
      draftDestination,
      draftEditGeneration: 0,
      pendingKey: null,
      normalizedText: '',
      boundary: {},
      sentAt: 0
    },
    'structured',
    '',
    { intent: { carried: { images, files: [] } } }
  )
  expect(readMobileNativeChatDraftInputs(scope).images).toEqual([])
  expect(countMobileNativeChatDraftImagesWithRecoverableSends(scope)).toBe(20)
  expect(countMobileNativeChatDraftImagesWithRecoverableSends(chat)).toBe(0)
  returnMobileNativeChatDraftImages(draftDestination, images, '')
  expect(countMobileNativeChatDraftImagesWithRecoverableSends(scope)).toBe(20)
  settleMobileNativeChatInFlightSend(id, 'kept')
  expect(countMobileNativeChatDraftImagesWithRecoverableSends(scope)).toBe(20)
  updateMobileNativeChatDraftInputs(draftDestination, (draft) => ({ ...draft, images: [] }))
  expect(countMobileNativeChatDraftImagesWithRecoverableSends(scope)).toBe(0)
})
