import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it } from 'vitest'
import type {
  NativeChatAnswerSendHooks,
  NativeChatAnswerSource
} from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-answer'
import { useMobileNativeChatAskHold } from './use-mobile-native-chat-ask-hold'

let tree: ReactTestRenderer | null = null
afterEach(() => {
  const shown = tree
  tree = null
  if (shown) {
    act(() => shown.unmount())
  }
})

const source = (over: Partial<NativeChatAnswerSource> = {}): NativeChatAnswerSource => ({
  submissions: [],
  queuedCards: [],
  working: false,
  ...over
})

function renderHold(initial: NativeChatAnswerSource) {
  let hold: ReturnType<typeof useMobileNativeChatAskHold> | null = null
  function Hold({ answerSource }: { answerSource: NativeChatAnswerSource }) {
    hold = useMobileNativeChatAskHold(answerSource)
    return null
  }
  act(() => {
    tree = create(createElement(Hold, { answerSource: initial }))
  })
  return {
    current: () => hold!,
    show: (next: NativeChatAnswerSource) =>
      act(() => tree!.update(createElement(Hold, { answerSource: next })))
  }
}

async function answerWith(
  hold: ReturnType<typeof useMobileNativeChatAskHold>,
  send: (hooks: NativeChatAnswerSendHooks) => boolean
): Promise<void> {
  await act(async () => {
    await hold.answer(async (hooks) => send(hooks))
  })
}

it('gives the question back when an accepted answer has no message to wait on', async () => {
  const view = renderHold(source())
  await answerWith(view.current(), () => true)
  expect(view.current().held).toBe(false)
})

it('holds an answer in doubt while the agent works, then gives it back', async () => {
  const view = renderHold(source({ working: true }))
  await answerWith(view.current(), (hooks) => {
    hooks.onCreated('answer-1')
    hooks.onUnconfirmed()
    return true
  })
  expect(view.current().held).toBe(true)
  expect(view.current().sending).toBe(false)
  view.show(source({ working: false }))
  expect(view.current().held).toBe(false)
})

it('gives the question back when its queued card is deleted', async () => {
  const view = renderHold(source({ working: true }))
  await answerWith(view.current(), (hooks) => {
    hooks.onCreated('answer-1')
    return true
  })
  view.show(source({ working: true, queuedCards: [{ messageId: 'answer-1', hold: 'turn' }] }))
  expect(view.current().held).toBe(true)
  view.show(source({ working: true, queuedCards: [] }))
  expect(view.current().held).toBe(false)
})
