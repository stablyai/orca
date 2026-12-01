// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  updateNativeChatComposerDraft,
  readNativeChatComposerDraft
} from '../../drafts/native-chat-composer-draft-store'
import { nativeChatPastedTextToken } from '../../paste/native-chat-pasted-text-reference'
import type { NativeChatStructuredComposerSend } from './use-native-chat-structured-composer-send'

// The item's host: an answer posted there is the only way a bound draft leaves.
const answer = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({ eventId: 'e-3' }))
vi.mock('../../../bots/items/use-bot-items', () => ({ commentOnBotItem: answer }))
vi.mock('../../../bots/items/use-bot-item-view', () => ({ rereadBotItemView: vi.fn() }))

const { useNativeChatComposerSubmit } = await import('./use-native-chat-composer-submit')
const { setNativeChatItemAnswerTarget } =
  await import('../../bot-items/native-chat-item-answer-target')

const SCOPE = 'structured:session-answer'

function submit(draft: string) {
  const sendStructured = vi.fn<NativeChatStructuredComposerSend>(async () => true)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a send reads only these transport fields before choosing its route.
  const onError = vi.fn()
  const transport = {
    onError,
    sendBlockedReason: 'Provider unavailable',
    optionSnapshot: [],
    optionsSurface: { setOption: vi.fn() },
    capturePresentation: () => () => true
  } as never
  const { result } = renderHook(() =>
    useNativeChatComposerSubmit({
      structuredTransport: transport,
      draftScopeKey: SCOPE,
      draft,
      caret: draft.length,
      textareaRef: { current: null },
      imageAttachments: [],
      disabled: false,
      sendPty: vi.fn(),
      sendStructured,
      setDraft: vi.fn(),
      setCaret: vi.fn()
    })
  )
  return { result, sendStructured, onError }
}

afterEach(() => {
  setNativeChatItemAnswerTarget(SCOPE, null)
  answer.mockClear()
  updateNativeChatComposerDraft(SCOPE, { text: '', images: [] }, 'immediate')
})

const TARGET = {
  bot: { hostId: 'local', id: 'bot-1' },
  uid: 'item-7',
  itemNumber: 7,
  answerLine: 0,
  questionEventId: 'e-2',
  sender: 'Quill',
  excerpt: 'CSV or JSON?',
  rowId: 'note-1'
} as const

it('sends a bound draft to the item question, never to the agent', () => {
  setNativeChatItemAnswerTarget(SCOPE, TARGET)
  const { result, sendStructured } = submit('After the train')
  act(() => result.current.send())
  expect(sendStructured).not.toHaveBeenCalled()
  expect(answer).toHaveBeenCalledTimes(1)
  expect(answer.mock.calls[0]?.slice(0, 3)).toEqual([TARGET.bot, 'item-7', 'After the train'])
})

it('sends to the agent once the chip is dismissed', () => {
  const { result, sendStructured } = submit('Hello')
  act(() => result.current.send())
  expect(answer).not.toHaveBeenCalled()
  expect(sendStructured).toHaveBeenCalledTimes(1)
})

it('refuses pasted text before admission while keeping the target and draft', () => {
  const draft = nativeChatPastedTextToken('d8a6f038-0fec-44ee-9610-20ea76c29625')
  setNativeChatItemAnswerTarget(SCOPE, TARGET)
  updateNativeChatComposerDraft(SCOPE, { text: draft }, 'immediate')
  const { result, sendStructured, onError } = submit(draft)
  act(() => result.current.send())
  expect(onError).toHaveBeenCalledWith('Remove attachments to reply to a question.')
  expect(readNativeChatComposerDraft(SCOPE).text).toBe(draft)
  expect(answer).not.toHaveBeenCalled()
  expect(sendStructured).not.toHaveBeenCalled()
})

it('holds overlapping submits to one item write and keeps the draft when refused', async () => {
  const draft = 'After the train'
  setNativeChatItemAnswerTarget(SCOPE, TARGET)
  updateNativeChatComposerDraft(SCOPE, { text: draft }, 'immediate')
  let reject: ((error: Error) => void) | undefined
  answer.mockImplementationOnce(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail
      })
  )
  const { result, sendStructured, onError } = submit(draft)
  act(() => {
    result.current.send()
    result.current.send()
  })
  expect(answer).toHaveBeenCalledTimes(1)
  await act(async () => reject?.(Object.assign(new Error('changed'), { code: 'item_changed' })))
  expect(onError).toHaveBeenCalledWith(
    'That question was answered or changed. Your reply is still here.'
  )
  expect(readNativeChatComposerDraft(SCOPE).text).toBe(draft)
  expect(sendStructured).not.toHaveBeenCalled()
})
