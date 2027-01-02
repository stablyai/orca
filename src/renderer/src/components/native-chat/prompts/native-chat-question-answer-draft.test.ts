// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentJournalResolution } from '#shared/agent-session/journal/agent-session-journal-types'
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
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '@/store/native-chat/drafts/native-chat-draft-views'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../pane/ownership/native-chat-view-memory'
import {
  nativeChatQuestionsAskedKey,
  useNativeChatQuestionAnswerDraftCleanup,
  writeNativeChatQuestionAnswerDraft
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

const TWO_QUESTIONS = ['Where first?', 'Which checks?'].map((question, index) => ({
  id: `q${index + 1}`,
  question,
  multiSelect: false,
  options: [],
  freeTextQuestionId: `q${index + 1}`
}))

/** The chat as its host shows it: which prompts are open, and how the others ended. */
const host = (
  open: string[],
  ended: Record<string, Partial<AgentJournalResolution>> = {},
  readCurrent = true
) => ({
  prompts: open.map((itemId) => ({ itemId, revision: 1 })),
  liveJournalItems: Object.entries(ended).map(([itemId, resolution], sequence) => ({
    itemId,
    revision: 2,
    sequence,
    observedAt: 1,
    body: {
      kind: 'question' as const,
      question: '',
      options: [],
      questions: itemId === 'form' ? TWO_QUESTIONS : TWO_QUESTIONS.slice(0, 1),
      resolution: {
        state: 'cancelled' as const,
        selectedOptionId: null,
        resolvedBy: null,
        resolvedAt: null,
        ...resolution
      }
    }
  })),
  readCurrent,
  status: 'ready' as const,
  awaitingPromptAuthority: false
})

const showChat = (initialProps: ReturnType<typeof host>) =>
  renderHook(
    (props: ReturnType<typeof host>) =>
      useNativeChatQuestionAnswerDraftCleanup('session-1', { kind: 'local' }, props),
    { initialProps }
  )

const messageBox = () => readNativeChatDraftCache('agent-session:session-1')

it('drops saved words once their own prompt was answered or dismissed', async () => {
  const approval = openApproval('push')
  act(() => approval.current?.onChange('keep the old page'))
  const { rerender } = showChat(host([], {}, false))
  rerender(host(['ask', 'push']))
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.has(SCOPE)).toBe(true)
  rerender(host(['push'], { ask: { state: 'pending' } }))
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.has(SCOPE)).toBe(true)
  rerender(host(['push'], { ask: { state: 'resolved', resolvedBy: 'phone' } }))
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.has(SCOPE)).toBe(false)
  expect(storage.drafts.has(APPROVAL_SCOPE)).toBe(true)
  rerender(host(['next'], { push: { cancelCause: 'dismissed' } }))
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.has(APPROVAL_SCOPE)).toBe(false)
  expect(messageBox()).toBe('')
})

it('moves an unsent answer to the message box once when its agent went away', async () => {
  const beforeMove = structuredClone(storage.drafts.get(SCOPE)!)
  writeNativeChatDraftCache('agent-session:session-1', 'my draft')
  const gone = host(['next'], { ask: { cancelCause: 'agentEnded' } })
  showChat(gone)
  showChat(gone)
  await nativeChatComposerDraftWritesSettled()
  expect(messageBox()).toBe('my draft\n\nhalf an answer')
  expect(storage.drafts.has(SCOPE)).toBe(false)
  // A crash between the two writes leaves the saved answer behind.
  storage.drafts.set(SCOPE, beforeMove)
  await reloadWindow()
  showChat(gone)
  await nativeChatComposerDraftWritesSettled()
  expect(messageBox()).toBe('my draft\n\nhalf an answer')
  expect(storage.drafts.has(SCOPE)).toBe(false)
})

it('moves the words typed on an approval to the message box when a coordinator answered it', () => {
  const approval = openApproval('push')
  act(() => approval.current?.onChange('keep the old page'))
  const resolvedBy = 'trusted-local:orchestration:approval:coordinator:dispatch-1'
  showChat(host(['ask'], { push: { state: 'resolved', resolvedBy } }))
  expect(messageBox()).toBe('keep the old page')
})

it('keeps several typed answers under their own questions', () => {
  writeNativeChatQuestionAnswerDraft(
    { sessionId: 'session-1', promptKey: 'form:1', asked: 'both' },
    { index: 1, selections: [[], []], otherText: ['the beta', 'all of them'] }
  )
  showChat(host([], { form: {} }))
  expect(messageBox()).toBe('> Where first?\n\nthe beta\n\n> Which checks?\n\nall of them')
})
