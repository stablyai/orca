import { expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../../../../shared/agent-session/agent-session-wire'
import {
  dismissNativeChatQuestions,
  EMPTY_NATIVE_CHAT_QUESTION_QUEUE,
  isNativeChatQuestionRetired,
  nativeChatQuestionKey,
  nativeChatQuestionSessionKey,
  reconcileNativeChatQuestionQueue
} from './native-chat-question-queue'

it('keeps the displayed question stable and retires dismissals only on host evidence', () => {
  const local = {
    hostKey: 'local',
    sessionId: 'chat',
    itemId: 'a',
    epoch: 'journal',
    observedAt: 2,
    revision: 1
  }
  const remote = { ...local, hostKey: 'environment:remote' }
  const nextItem = { ...local, itemId: 'b' }
  const nextChat = { ...local, sessionId: 'other-chat' }
  const oldest = { ...local, itemId: 'oldest', observedAt: 1 }
  const revised = { ...remote, revision: 2 }
  const options = {
    visibleSessions: new Set<string>(),
    overlayOpen: false,
    isRetired: () => false
  }

  const initial = reconcileNativeChatQuestionQueue(
    EMPTY_NATIVE_CHAT_QUESTION_QUEUE,
    [nextChat, nextItem, local, remote, oldest],
    options
  )
  expect(initial.queue).toEqual([oldest, remote, local, nextItem, nextChat])
  const beforeOlderArrived = reconcileNativeChatQuestionQueue(
    EMPTY_NATIVE_CHAT_QUESTION_QUEUE,
    [local, remote],
    options
  )
  const updated = reconcileNativeChatQuestionQueue(
    beforeOlderArrived.state,
    [remote, revised, oldest, local],
    options
  )
  expect(updated.queue).toEqual([revised, oldest, local])

  const modal = reconcileNativeChatQuestionQueue(updated.state, updated.queue, {
    ...options,
    overlayOpen: true
  })
  expect(modal.queue).toEqual([])
  expect(reconcileNativeChatQuestionQueue(modal.state, updated.queue, options).queue[0]).toEqual(
    revised
  )

  const visible = reconcileNativeChatQuestionQueue(updated.state, updated.queue, {
    ...options,
    visibleSessions: new Set([nativeChatQuestionSessionKey(remote)])
  })
  expect(visible.queue).toEqual([oldest, local])
  expect(reconcileNativeChatQuestionQueue(visible.state, updated.queue, options).queue).toContain(
    revised
  )

  const covered = { ...options, overlayOpen: true }
  const unseen = reconcileNativeChatQuestionQueue(
    EMPTY_NATIVE_CHAT_QUESTION_QUEUE,
    [local],
    covered
  )
  const unseenWithOlder = reconcileNativeChatQuestionQueue(unseen.state, [local, oldest], covered)
  expect(unseenWithOlder.queue).toEqual([])
  expect(
    reconcileNativeChatQuestionQueue(unseenWithOlder.state, [local, oldest], options).queue
  ).toEqual([oldest, local])

  const later = dismissNativeChatQuestions(updated.state, [revised])
  const disconnected = reconcileNativeChatQuestionQueue(later, [local], options)
  expect(disconnected.queue).toEqual([local])
  const reconnected = reconcileNativeChatQuestionQueue(
    disconnected.state,
    [{ ...revised, revision: 3 }, local, nextItem],
    options
  )
  expect(reconnected.queue).toEqual([local, nextItem])

  const retired = reconcileNativeChatQuestionQueue(reconnected.state, [local], {
    ...options,
    isRetired: (question) => nativeChatQuestionKey(question) === nativeChatQuestionKey(remote)
  })
  expect(retired.state.dismissed.size).toBe(0)
  const rehydrated = { ...remote, epoch: 'replacement' }
  const newRemote = { ...remote, itemId: 'new-question' }
  expect(
    reconcileNativeChatQuestionQueue(retired.state, [rehydrated, newRemote], options).queue
  ).toEqual([rehydrated, newRemote])
})

it('keeps a Later dismissal through chat release and lost contact until the live journal retires it', () => {
  const question = {
    hostKey: 'local',
    sessionId: 'chat',
    itemId: 'a',
    epoch: 'journal',
    observedAt: 2,
    revision: 1
  }
  const released: AgentSessionStatusSummary = {
    sessionId: 'chat',
    workspaceId: 'workspace',
    agent: 'claude',
    status: 'attention',
    latestPrompt: '',
    updatedAt: 1
  }
  const live = {
    ...released,
    pendingBlockingQuestions: [{ itemId: 'a', revision: 1, observedAt: 2 }],
    blockingQuestionEpoch: 'journal'
  }
  const answered = { ...released, pendingBlockingQuestions: [] }
  const later = dismissNativeChatQuestions(EMPTY_NATIVE_CHAT_QUESTION_QUEUE, [question])
  const dismissedAfter = (
    summary: AgentSessionStatusSummary | undefined,
    observation: 'live' | 'unverifiable'
  ) =>
    reconcileNativeChatQuestionQueue(later, [], {
      visibleSessions: new Set(),
      overlayOpen: false,
      isRetired: (ref) => isNativeChatQuestionRetired(ref, summary, observation)
    }).state.dismissed.size

  expect(dismissedAfter(live, 'live')).toBe(1)
  expect(dismissedAfter(released, 'live')).toBe(1)
  expect(dismissedAfter(answered, 'unverifiable')).toBe(1)
  expect(dismissedAfter({ ...live, blockingQuestionEpoch: 'replacement' }, 'live')).toBe(0)
  expect(dismissedAfter(answered, 'live')).toBe(0)
  expect(dismissedAfter(undefined, 'unverifiable')).toBe(0)
})
