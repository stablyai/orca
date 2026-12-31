import { expect, it } from 'vitest'
import { ConnectorPromptCards, type PromptCardOps } from './connector-prompt-cards'
import { typedChoice } from './connector-typed-answer'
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

// A slow one stops everything for half a minute.
it('reads a choice from signs and from a long message at once, and takes neither for one', () => {
  const options = [
    { id: 'a', label: 'Tea' },
    { id: 'b', label: '...' }
  ]
  const started = performance.now()
  for (const text of ['!', `${'!'.repeat(200_000)}a`, `${'!'.repeat(200_000)}`]) {
    expect(typedChoice(options, text)).toBeNull()
  }
  expect(performance.now() - started).toBeLessThan(2_000)
  expect(typedChoice(options, '“Tea”!')).toBe('a')
})
