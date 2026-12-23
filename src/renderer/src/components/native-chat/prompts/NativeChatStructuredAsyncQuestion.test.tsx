// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AskPrompt } from '../../../../../shared/native-chat/input/questions/native-chat-ask-types'
import type { AgentJournalSubmission } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionSendOutcome } from '../session/structured/delivery/structured-agent-session-send-runtime'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../pane/ownership/native-chat-view-memory'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import { NativeChatStructuredAsyncQuestion } from './NativeChatStructuredAsyncQuestion'

const askedIn = (row: string): AskPrompt => ({
  questions: [{ question: 'Ship it?', multiSelect: false, options: [{ label: 'Yes' }] }],
  replyAsMessage: true,
  occurrenceIds: [row]
})
let shown = askedIn('question-1')

vi.mock('./use-native-chat-async-questions', () => ({
  useNativeChatAsyncQuestions: () => ({
    prompt: shown,
    announcement: { id: 0, text: '' },
    answerPending: false,
    heldSteers: [],
    dismiss: () => {},
    ownerKey: 'owner'
  })
}))
// The card is a plain button: these tests are about when the chat offers another answer.
vi.mock('./NativeChatQuestionCard', () => ({
  NativeChatQuestionCard: (props: {
    isSubmitting: boolean
    onAnswer: (selections: unknown[]) => void
  }) => (
    <button disabled={props.isSubmitting} onClick={() => props.onAnswer([{ indices: [0] }])}>
      Answer
    </button>
  )
}))

const TAB = { tabId: 'tab-1', worktreeId: 'wt-1' }

beforeEach(() => {
  shown = askedIn('question-1')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these checks read only a tab's id.
  useAppStore.setState({ unifiedTabsByWorktree: { [TAB.worktreeId]: [{ id: TAB.tabId } as Tab] } })
})
afterEach(() => {
  cleanup()
  releaseNativeChatViewTabs([TAB.tabId])
})

const answerButton = (view: ReturnType<typeof render>): HTMLButtonElement => {
  const found = view.getByRole('button')
  if (!(found instanceof HTMLButtonElement)) {
    throw new Error('Answer is not a button')
  }
  return found
}

function sender() {
  const settles: ((outcome: StructuredAgentSessionSendOutcome) => void)[] = []
  const send = vi.fn<NativeChatStructuredComposerTransport['send']>((_text, _files, options) => {
    options?.onCreated?.(`answer-${settles.length + 1}`)
    settles.push((outcome) => options?.onSettled?.(outcome))
    return true
  })
  const settle = async (outcome: StructuredAgentSessionSendOutcome): Promise<void> => {
    await act(async () => settles.at(-1)?.(outcome))
  }
  return { send, settle }
}

function chat(
  send: NativeChatStructuredComposerTransport['send'],
  submissions: AgentJournalSubmission[] = [],
  working = false
): React.JSX.Element {
  return (
    <NativeChatViewTabContext value={TAB}>
      <NativeChatStructuredAsyncQuestion
        paneKey="pane"
        sourceKey="source"
        sourceScope="scope"
        session={{ messages: [], readPhase: 'ready' }}
        submissions={submissions}
        working={working}
        send={send}
      />
    </NativeChatViewTabContext>
  )
}

const submission = (
  clientMessageId: string,
  dispatchState: AgentJournalSubmission['dispatchState']
): AgentJournalSubmission => ({
  clientMessageId,
  fence: 1,
  payloadFingerprint: 'answer',
  dispatchState,
  providerItemId: null,
  reason: dispatchState === 'rejected' ? 'Codex ended the turn without it.' : null,
  submittedAt: 1,
  resolvedAt: dispatchState === 'pending' ? null : 2
})

// The hold rule itself is covered on `nativeChatAnswerGivenBack`; this checks the card follows it.
it('answers each question occurrence once until the host gives the answer back', async () => {
  const { send, settle } = sender()
  const view = render(chat(send))
  act(() => answerButton(view).click())
  // The host recorded it, and the chat read past that receipt before any row or submission showed.
  await settle('recorded')
  expect(answerButton(view).disabled).toBe(true)
  act(() => answerButton(view).click())
  // Accepted before the delivered row rendered.
  view.rerender(chat(send, [submission('answer-1', 'accepted')]))
  expect(answerButton(view).disabled).toBe(true)
  expect(send).toHaveBeenCalledTimes(1)
  view.rerender(chat(send, [submission('answer-1', 'rejected')]))
  act(() => answerButton(view).click())
  expect(send).toHaveBeenCalledTimes(2)
  // Its reply never came: held while the turn runs, given back once it ends.
  await settle('unconfirmed')
  view.rerender(chat(send, [submission('answer-1', 'rejected')], true))
  expect(answerButton(view).disabled).toBe(true)
  view.rerender(chat(send, [submission('answer-1', 'rejected')]))
  expect(answerButton(view).disabled).toBe(false)
  // A chat released mid-send returns still holding its answer.
  act(() => answerButton(view).click())
  view.unmount()
  const again = render(chat(send))
  await settle('recorded')
  expect(answerButton(again).disabled).toBe(true)
  // A re-asked question is a new occurrence.
  shown = askedIn('question-2')
  again.rerender(chat(send))
  act(() => answerButton(again).click())
  expect(send).toHaveBeenCalledTimes(4)
})
