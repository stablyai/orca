// @vitest-environment happy-dom
import { act, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../../../shared/window-ownership/window-claims'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import {
  beginBotItemQuestionOpen,
  consumeBotItemQuestionInChat,
  targetBotItemQuestion,
  useBotItemQuestionChatTarget
} from '@/components/bots/items/bot-item-question-chat-target'
import { mount, begin } from './native-chat-question-history.test-support'

it('restores the historical slice and anchor if a discovered question disappears before landing', async () => {
  const chat = mount(false)
  const before = await begin(chat)
  await waitFor(() =>
    expect(chat.result.current.request.railJump?.botQuestion?.questionId).toBe('question')
  )
  chat.rerender({ questionPresent: false })
  await waitFor(() => expect(useBotItemQuestionChatTarget.getState().target).toBeNull())
  expect(chat.result.current.history.state).toBe(before)
  await waitFor(() => expect(chat.align).toHaveBeenCalledWith(expect.any(HTMLElement), 'start', 20))
})

it('restores the original history when a replacement question fails', async () => {
  const chat = mount(false)
  const before = await begin(chat)
  await waitFor(() => expect(chat.result.current.request.railJump?.botQuestion).toBeDefined())
  const olderJump = chat.result.current.request.railJump
  let newer = 0
  act(() => {
    const requestId = beginBotItemQuestionOpen()
    newer = requestId
    targetBotItemQuestion({
      requestId,
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceId: 'folder:home',
      sessionId: 'chat',
      tabId: 'tab',
      itemUid: 'item',
      questionId: 'question'
    })
  })
  await waitFor(() => expect(chat.result.current.request.railJump?.botQuestion).toBeDefined())
  act(() => olderJump?.onFailed?.())
  expect(useBotItemQuestionChatTarget.getState().target?.requestId).toBe(newer)
  chat.rerender({ questionPresent: false })
  await waitFor(() => expect(useBotItemQuestionChatTarget.getState().target).toBeNull())
  expect(chat.result.current.history.state).toBe(before)
  await waitFor(() => expect(chat.align).toHaveBeenCalledWith(expect.any(HTMLElement), 'start', 20))
})

it('discards the original history when a replacement lands successfully', async () => {
  const chat = mount(false)
  await begin(chat)
  await waitFor(() => expect(chat.result.current.request.railJump?.botQuestion).toBeDefined())
  act(() => {
    const requestId = beginBotItemQuestionOpen()
    targetBotItemQuestion({
      requestId,
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceId: 'folder:home',
      sessionId: 'chat',
      tabId: 'tab',
      itemUid: 'item',
      questionId: 'question'
    })
  })
  const row = chat.root.querySelector('[data-index="0"]')
  if (!row) {
    throw new Error('Expected synthetic row')
  }
  const question = document.createElement('div')
  question.dataset.botNeedsYouItem = 'item'
  question.dataset.botNeedsYouQuestion = 'question'
  await act(async () => {
    row.append(question)
    await Promise.resolve()
  })
  await waitFor(() => expect(useBotItemQuestionChatTarget.getState().target).toBeNull())
  expect(chat.result.current.history.state).toBeNull()
})

it('discards a suspended checkpoint when the reader navigates before replacement admission', async () => {
  const chat = mount(false)
  await begin(chat)
  await waitFor(() => expect(chat.result.current.request.railJump?.botQuestion).toBeDefined())
  let requestId = 0
  act(() => {
    requestId = beginBotItemQuestionOpen()
  })
  act(() => chat.result.current.navigation.beginNavigation())
  act(() =>
    targetBotItemQuestion({
      requestId,
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceId: 'folder:home',
      sessionId: 'chat',
      tabId: 'tab',
      itemUid: 'item',
      questionId: 'question'
    })
  )
  expect(useBotItemQuestionChatTarget.getState().target).toBeNull()
  expect(chat.result.current.history.state).toBeNull()
})

it('does not let another tab cancel or discard a same-tab replacement', async () => {
  const chat = mount(false)
  const before = await begin(chat)
  await waitFor(() => expect(chat.result.current.request.railJump?.botQuestion).toBeDefined())
  let requestId = 0
  act(() => {
    requestId = beginBotItemQuestionOpen()
  })
  act(() => consumeBotItemQuestionInChat(LOCAL_EXECUTION_HOST_ID, 'folder:home', 'chat', 'other'))
  act(() =>
    targetBotItemQuestion({
      requestId,
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceId: 'folder:home',
      sessionId: 'chat',
      tabId: 'tab',
      itemUid: 'item',
      questionId: 'question'
    })
  )
  await waitFor(() => expect(chat.result.current.request.railJump?.botQuestion).toBeDefined())
  chat.rerender({ questionPresent: false })
  await waitFor(() => expect(useBotItemQuestionChatTarget.getState().target).toBeNull())
  expect(chat.result.current.history.state).toBe(before)
})

it('does not cancel a newer request started reentrantly during reader navigation', async () => {
  const chat = mount(false)
  await begin(chat)
  await waitFor(() => expect(chat.result.current.request.railJump?.botQuestion).toBeDefined())
  act(() => {
    beginBotItemQuestionOpen()
  })
  let newer = 0
  const stop = useBotItemQuestionChatTarget.subscribe((state) => {
    if (state.target === null && newer === 0) {
      newer = -1
      const requestId = beginBotItemQuestionOpen()
      newer = requestId
      targetBotItemQuestion({
        requestId,
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceId: 'folder:home',
        sessionId: 'chat',
        tabId: 'tab',
        itemUid: 'item',
        questionId: 'question'
      })
    }
  })
  try {
    act(() => chat.result.current.navigation.beginNavigation())
    expect(newer).toBeGreaterThan(0)
    expect(useBotItemQuestionChatTarget.getState().target?.requestId).toBe(newer)
  } finally {
    stop()
  }
})

it('does not restore a checkpoint after its transcript changes during admission', async () => {
  const chat = mount(false)
  await begin(chat)
  await waitFor(() => expect(chat.result.current.request.railJump?.botQuestion).toBeDefined())
  let requestId = 0
  act(() => {
    requestId = beginBotItemQuestionOpen()
  })
  chat.rerender({ questionPresent: true, transcriptKey: 'cleared' })
  act(() =>
    targetBotItemQuestion({
      requestId,
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceId: 'folder:home',
      sessionId: 'chat',
      tabId: 'tab',
      itemUid: 'item',
      questionId: 'question'
    })
  )
  await waitFor(() => expect(chat.result.current.request.railJump?.botQuestion).toBeDefined())
  chat.rerender({ questionPresent: false, transcriptKey: 'cleared' })
  await waitFor(() => expect(useBotItemQuestionChatTarget.getState().target).toBeNull())
  expect(chat.result.current.history.state).toBeNull()
})

it('does not transfer the saved slice to a different tab', async () => {
  const chat = mount(false)
  await begin(chat)
  await waitFor(() => expect(chat.result.current.request.railJump?.botQuestion).toBeDefined())
  const oldJump = chat.result.current.request.railJump
  let requestId = 0
  act(() => {
    requestId = beginBotItemQuestionOpen()
  })
  act(() =>
    targetBotItemQuestion({
      requestId,
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceId: 'folder:home',
      sessionId: 'chat',
      tabId: 'other',
      itemUid: 'item',
      questionId: 'question'
    })
  )
  act(() => oldJump?.onFailed?.())
  expect(useBotItemQuestionChatTarget.getState().target?.requestId).toBe(requestId)
  expect(chat.result.current.history.state).toBeNull()
})

it('does not transfer after the destination moves to another window', async () => {
  const chat = mount(false)
  try {
    await begin(chat)
    await waitFor(() => expect(chat.result.current.request.railJump?.botQuestion).toBeDefined())
    let requestId = 0
    act(() => {
      requestId = beginBotItemQuestionOpen()
    })
    act(() =>
      setWindowOwnershipSnapshot({
        claims: [],
        ownerByWorkspace: {
          [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'folder:home')]: 'other-window'
        }
      })
    )
    act(() =>
      targetBotItemQuestion({
        requestId,
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceId: 'folder:home',
        sessionId: 'chat',
        tabId: 'tab',
        itemUid: 'item',
        questionId: 'question'
      })
    )
    expect(useBotItemQuestionChatTarget.getState().target).toBeNull()
    expect(chat.result.current.history.state).toBeNull()
  } finally {
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  }
})

it('leaves a replacement intact when the old view unmounts and reports late failure', async () => {
  const chat = mount(false)
  await begin(chat)
  await waitFor(() => expect(chat.result.current.request.railJump?.botQuestion).toBeDefined())
  const oldJump = chat.result.current.request.railJump
  let requestId = 0
  act(() => {
    requestId = beginBotItemQuestionOpen()
  })
  chat.unmount()
  act(() =>
    targetBotItemQuestion({
      requestId,
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceId: 'folder:home',
      sessionId: 'chat',
      tabId: 'tab',
      itemUid: 'item',
      questionId: 'question'
    })
  )
  act(() => oldJump?.onFailed?.())
  expect(useBotItemQuestionChatTarget.getState().target?.requestId).toBe(requestId)
})

it('keeps live history after a real question landing', async () => {
  const chat = mount(true)
  await begin(chat)
  await waitFor(() => expect(useBotItemQuestionChatTarget.getState().target).toBeNull())
  expect(chat.result.current.history.state).toBeNull()
  expect(chat.align).toHaveBeenCalled()
})
