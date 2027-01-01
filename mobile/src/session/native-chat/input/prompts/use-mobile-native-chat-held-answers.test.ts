import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it } from 'vitest'
import type { AgentSessionQueuedMessage } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import { projectStructuredAgentSessionMessages } from '#shared/agent-session/view/structured-agent-session-message-projection'
import { steeringQueuedMessageEchoes } from '#shared/agent-session/view/structured-agent-session-steering-echoes'
import { translate } from '../../../../i18n/mobile-i18n'
import { mobileQueuedMessageCards } from '../queued-messages/mobile-structured-queued-message-cards'
import { useMobileNativeChatAskHold } from './use-mobile-native-chat-ask-hold'
import { useMobileNativeChatPrompts } from './use-mobile-native-chat-prompts'

// An answer on its way into the running turn is drawn in the chat, not as a card. Its question
// must still read as answered, and come back if the answer is withdrawn.

const answer: AgentSessionQueuedMessage = {
  messageId: 'answer',
  position: 0,
  state: 'waiting',
  steers: true,
  body: {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: '> Which database?\n\nPostgres' }]
  }
}
const noSkip = {
  skippedThrough: undefined,
  awaiting: { itemId: 'old-question', text: 'Which database?' },
  save: async () => true
}
let renderer: ReactTestRenderer | undefined
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
})

function chat() {
  let prompts!: ReturnType<typeof useMobileNativeChatPrompts>
  let hold!: ReturnType<typeof useMobileNativeChatAskHold>
  function Chat({ queue }: { queue: readonly AgentSessionQueuedMessage[] }): null {
    const session = { agentWorking: true, queuePaused: false }
    prompts = useMobileNativeChatPrompts({
      enabled: true,
      structured: {
        permission: null,
        question: null,
        sendWithOutcome: async () => 'queued',
        sendFollowUp: null,
        asyncQuestionSkip: noSkip,
        queued: { cards: mobileQueuedMessageCards(queue, [], translate, session) }
      },
      status: null,
      messages: projectStructuredAgentSessionMessages(
        [],
        steeringQueuedMessageEchoes(queue, [], [], session),
        []
      ),
      transcriptLoading: false,
      asyncSourceScope: 'chat',
      hiddenAsyncIds: new Set()
    })
    hold = useMobileNativeChatAskHold({
      submissions: [],
      queuedCards: prompts.queuedCards,
      working: true
    })
    return null
  }
  const show = (queue: readonly AgentSessionQueuedMessage[]) =>
    act(() => {
      const element = createElement(Chat, { queue })
      if (renderer) {
        renderer.update(element)
      } else {
        renderer = create(element)
      }
    })
  return {
    show,
    asked: () => prompts.ask?.questions.map(({ question }) => question) ?? [],
    hold: () => hold
  }
}

it('closes a question while its answer waits, and asks again when the answer is withdrawn', async () => {
  const { show, asked, hold } = chat()
  show([])
  expect(asked()).toEqual(['Which database?'])
  await act(() =>
    hold().answer(async (hooks) => {
      hooks.onCreated?.('answer')
      return true
    })
  )
  expect(hold().held).toBe(true)

  show([answer])
  expect(asked()).toEqual([])

  show([])
  expect(asked()).toEqual(['Which database?'])
  expect(hold().held).toBe(false)
})
