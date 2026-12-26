import { expect, it } from 'vitest'
import { ConnectorPromptCards, type PromptCardOps } from './connector-prompt-cards'
import type { ConversationEvent } from './external-conversation-events'

type TestCard = { id: string }

const PROMPT_EVENT: Extract<ConversationEvent, { kind: 'prompt' }> = {
  kind: 'prompt',
  conversation: { source: 'telegram', externalId: 'bot-1:chat-1' },
  worktreeId: 'wt-1',
  paneKey: 'pane-1',
  prompt: {
    kind: 'approval',
    promptId: 'prompt-1',
    tool: 'Bash',
    summary: 'Run tests',
    options: [{ id: 'allow', label: 'Allow' }]
  }
}

it('settles a card answered while its post is in flight before closing it', async () => {
  const cards = new ConnectorPromptCards<TestCard>((card) => card.id)
  const postStarted = Promise.withResolvers<void>()
  const posted = Promise.withResolvers<TestCard>()
  const settledWhenClosing: boolean[] = []
  const ops: PromptCardOps<TestCard> = {
    post: () => {
      postStarted.resolve()
      return posted.promise
    },
    retire: async (retired) => {
      settledWhenClosing.push(...retired.map((card) => cards.isSettled(card.id)))
    }
  }

  const showing = cards.handle(PROMPT_EVENT, ops)
  await postStarted.promise
  await cards.handle({ ...PROMPT_EVENT, answered: true }, ops)
  posted.resolve({ id: 'card-1' })
  await showing

  expect(settledWhenClosing).toEqual([true])
})

it('only matches replies to a blocking text question while its card is open', async () => {
  const cards = new ConnectorPromptCards<TestCard>((card) => card.id)
  const ops: PromptCardOps<TestCard> = {
    post: async (prompt) => ({ id: prompt.promptId }),
    retire: async () => {}
  }
  const question = {
    kind: 'question' as const,
    question: 'Which platforms?',
    promptId: 'platforms',
    options: [{ id: 'skip', label: 'Skip' }],
    byReply: true as const
  }
  const reply = () => cards.findReply((card) => card.id === 'platforms')
  await cards.handle({ ...PROMPT_EVENT, prompt: question }, ops)
  expect(reply()).toEqual({ id: 'platforms' })
  await cards.handle(PROMPT_EVENT, ops)
  expect(reply()).toBeUndefined()
  expect(cards.findReply(() => true)).toBeUndefined()
  await cards.handle({ ...PROMPT_EVENT, prompt: { ...question, outlivesTurn: true } }, ops)
  expect(reply()).toBeUndefined()
})
