// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { structuredQuestionCard } from '#shared/native-chat/input/questions/structured-agent-question-card'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import {
  flushNativeChatComposerDrafts,
  nativeChatComposerDraftWritesSettled
} from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import {
  nativeChatQuestionsAskedKey,
  useNativeChatApprovalWords,
  useNativeChatQuestionAnswerDraftCleanup
} from './native-chat-question-answer-draft'
import { useNativeChatQuestionForm } from './use-native-chat-question-form'

const SCOPE = 'question-answer:session-1'
let storage = createMemoryNativeChatComposerDraftStorage()

const openQuestion = (memoryKey: string, optionId = 'short') => {
  const questions = [
    {
      id: 'q1',
      question: 'Which name?',
      multiSelect: false,
      options: [{ id: optionId, label: 'Short' }]
    }
  ]
  return renderHook(() =>
    useNativeChatQuestionForm({
      prompt: structuredQuestionCard(questions).prompt,
      memoryKey,
      savedAnswer: {
        sessionId: 'session-1',
        promptKey: memoryKey,
        asked: nativeChatQuestionsAskedKey(questions)
      }
    })
  ).result
}

/** Everything in memory goes; only what reached storage comes back. */
async function reloadWindow(): Promise<void> {
  flushNativeChatComposerDrafts()
  await nativeChatComposerDraftWritesSettled()
  cleanup()
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
}

beforeEach(async () => {
  storage = createMemoryNativeChatComposerDraftStorage()
  await reloadWindow()
  const form = openQuestion('ask:1')
  act(() => form.current.setOtherText(['half an answer']))
  await reloadWindow()
})

afterEach(() => {
  cleanup()
  clearNativeChatComposerDraftsForTests()
})

it('brings a typed answer back after a reload, to that exact question only', () => {
  expect(openQuestion('ask:2').current.otherText).toEqual([''])
  expect(openQuestion('other:1').current.otherText).toEqual([''])
  expect(openQuestion('ask:1').current.otherText).toEqual(['half an answer'])
  expect(openQuestion('ask:1', 'long').current.otherText).toEqual([''])
})

it('brings the words typed on an approval back after a reload, to that request only', async () => {
  const open = (promptKey: string) =>
    renderHook(() => useNativeChatApprovalWords({ sessionId: 'session-1', promptKey, asked: 'a' }))
      .result
  const approval = open('push:1')
  act(() => approval.current.setWords('keep the old page'))
  expect(approval.current.words).toBe('keep the old page')
  await reloadWindow()
  expect(open('push:2').current.words).toBe('')
  expect(open('push:1').current.words).toBe('keep the old page')
})

it('drops the saved answer only once the host says the question is no longer open', async () => {
  const controller = (prompts: string[], readCurrent: boolean) => ({
    prompts: prompts.map((itemId) => ({ itemId, revision: 1 })),
    readCurrent,
    status: 'ready' as const,
    awaitingPromptAuthority: false
  })
  const { rerender } = renderHook(
    (props: ReturnType<typeof controller>) =>
      useNativeChatQuestionAnswerDraftCleanup('session-1', props),
    { initialProps: controller([], false) }
  )
  rerender(controller(['ask'], true))
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.has(SCOPE)).toBe(true)
  rerender(controller(['next'], true))
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.has(SCOPE)).toBe(false)
})
