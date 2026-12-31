// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { StructuredPromptItem } from '#shared/agent-session/view/structured-agent-session-message-projection'
import { structuredQuestionCard } from '#shared/native-chat/input/questions/structured-agent-question-card'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { useAppStore } from '@/store'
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
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../pane/ownership/native-chat-view-memory'
import {
  nativeChatQuestionsAskedKey,
  useNativeChatQuestionAnswerDraftCleanup
} from './native-chat-question-answer-draft'
import { useNativeChatApprovalDeclineWords } from './use-native-chat-approval-decline-words'
import { useNativeChatQuestionForm } from './use-native-chat-question-form'

const SCOPE = 'question-answer:session-1'
const APPROVAL_SCOPE = 'approval-words:session-1'
const TAB = { tabId: 'tab-1', worktreeId: 'wt-1' }
let storage = createMemoryNativeChatComposerDraftStorage()

const inTab = ({ children }: { children: ReactNode }) =>
  createElement(NativeChatViewTabContext, { value: TAB }, children)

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

const openApproval = (itemId: string) => {
  const prompt: StructuredPromptItem = {
    itemId,
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'approval',
      title: 'Run it?',
      detail: null,
      options: [{ id: 'no', label: 'No', intent: 'reject_once' }],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    }
  }
  const hold = { respond: async () => null, holds: () => false }
  const reply = { sessionId: 'session-1', agentLabel: 'Claude', send: () => true }
  return renderHook(() => useNativeChatApprovalDeclineWords(prompt, hold, reply), {
    wrapper: inTab
  }).result
}

/** Everything in memory goes; only what reached storage comes back. */
async function reloadWindow(): Promise<void> {
  flushNativeChatComposerDrafts()
  await nativeChatComposerDraftWritesSettled()
  cleanup()
  releaseNativeChatViewTabs([TAB.tabId])
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
}

beforeEach(async () => {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these checks read only a tab's id.
      [TAB.worktreeId]: [{ id: TAB.tabId } as Tab]
    }
  })
  storage = createMemoryNativeChatComposerDraftStorage()
  await reloadWindow()
  const form = openQuestion('ask:1')
  act(() => form.current.setOtherText(['half an answer']))
  await reloadWindow()
})

afterEach(() => {
  cleanup()
  releaseNativeChatViewTabs([TAB.tabId])
  clearNativeChatComposerDraftsForTests()
})

it('brings a typed answer back after a reload, to that exact question only', () => {
  expect(openQuestion('ask:2').current.otherText).toEqual([''])
  expect(openQuestion('other:1').current.otherText).toEqual([''])
  expect(openQuestion('ask:1').current.otherText).toEqual(['half an answer'])
  expect(openQuestion('ask:1', 'long').current.otherText).toEqual([''])
})

it('brings the words typed on an approval back after a reload, to that request only', async () => {
  const approval = openApproval('push')
  act(() => approval.current?.onChange('keep the old page'))
  await reloadWindow()
  expect(openApproval('other').current?.value).toBe('')
  expect(openApproval('push').current?.value).toBe('keep the old page')
})

it('keeps a half answered question and the words typed on an approval apart over a reload', async () => {
  const approval = openApproval('push')
  act(() => approval.current?.onChange('keep the old page'))
  await reloadWindow()
  expect(openQuestion('ask:1').current.otherText).toEqual(['half an answer'])
  expect(openApproval('push').current?.value).toBe('keep the old page')
})

it('drops saved words only once the host says their own prompt is no longer open', async () => {
  const approval = openApproval('push')
  act(() => approval.current?.onChange('keep the old page'))
  flushNativeChatComposerDrafts()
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
  rerender(controller(['ask', 'push'], true))
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.has(SCOPE)).toBe(true)
  expect(storage.drafts.has(APPROVAL_SCOPE)).toBe(true)
  rerender(controller(['push'], true))
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.has(SCOPE)).toBe(false)
  expect(storage.drafts.has(APPROVAL_SCOPE)).toBe(true)
  rerender(controller(['next'], true))
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.has(APPROVAL_SCOPE)).toBe(false)
})
