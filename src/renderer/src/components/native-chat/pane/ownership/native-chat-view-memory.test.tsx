// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  NativeChatViewTabContext,
  readNativeChatViewMemory,
  releaseNativeChatViewTabs,
  useNativeChatViewState,
  writeNativeChatViewMemory
} from './native-chat-view-memory'
import {
  readNativeChatQuestionForm,
  writeNativeChatQuestionForm
} from '../../prompts/use-native-chat-question-form'

const TAB = { tabId: 'tab-1', worktreeId: 'wt-1' }

function setTabs(ids: readonly string[]): void {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these checks read only a tab's id.
      [TAB.worktreeId]: ids.map((id) => ({ id }) as Tab)
    }
  })
}

const inTab = ({ children }: { children: ReactNode }) => (
  <NativeChatViewTabContext value={TAB}>{children}</NativeChatViewTabContext>
)

beforeEach(() => setTabs([TAB.tabId]))
afterEach(() => {
  cleanup()
  releaseNativeChatViewTabs([TAB.tabId])
  sessionStorage.clear()
})

it('restores a typed answer only for the same pending question and conversation', () => {
  const tab = { ...TAB, conversation: 'chat-1' }
  const form = { index: 0, selections: [[-1]], otherText: ['Unsent answer'] }
  writeNativeChatQuestionForm(tab, 'question:1', form)
  expect(readNativeChatQuestionForm(tab, 'question:1')).toEqual(form)
  expect(readNativeChatQuestionForm(tab, 'question:2')).toBeUndefined()
  expect(
    readNativeChatQuestionForm({ ...tab, conversation: 'chat-2' }, 'question:1')
  ).toBeUndefined()
})

it('a request from a closed tab never touches the same tab id opened again', () => {
  const first = renderHook(() => useNativeChatViewState('busy', false), { wrapper: inTab })
  act(() => first.result.current[1](true))
  const lateSettle = first.result.current[1]
  first.unmount()
  releaseNativeChatViewTabs([TAB.tabId])
  // The id opens again, as a restored launch slot can, and starts its own request.
  const again = renderHook(() => useNativeChatViewState('busy', false), { wrapper: inTab })
  act(() => again.result.current[1](true))
  act(() => lateSettle(false))
  expect(again.result.current[0]).toBe(true)
})

it('the newest-few cap drops settled entries, never one still in flight', () => {
  writeNativeChatViewMemory(TAB, 'answer:0', { inFlight: true }, 2)
  for (let index = 1; index <= 4; index++) {
    writeNativeChatViewMemory(TAB, `answer:${index}`, { inFlight: false }, 2)
  }
  expect(readNativeChatViewMemory(TAB, 'answer:0')).toEqual({ inFlight: true })
  expect(readNativeChatViewMemory(TAB, 'answer:1')).toBeUndefined()
  expect(readNativeChatViewMemory(TAB, 'answer:4')).toEqual({ inFlight: false })
})
