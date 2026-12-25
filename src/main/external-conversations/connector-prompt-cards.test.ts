import { describe, expect, it, vi } from 'vitest'
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import { ConnectorPromptCards, type PromptCardOps } from './connector-prompt-cards'
import type { ConversationEvent } from './external-conversation-events'

type TestCard = { id: string }

function makePrompt(promptId: string): ConnectorPrompt {
  return {
    kind: 'approval',
    promptId,
    tool: 'Bash',
    summary: 'Run tests',
    options: [{ id: 'allow', label: 'Allow' }]
  }
}

function promptEvent(
  prompt: ConnectorPrompt,
  extra?: { answered?: true; closed?: true; answeredWith?: string }
): ConversationEvent {
  return {
    kind: 'prompt',
    conversation: { source: 'telegram', externalId: 'bot-1:chat-1' },
    worktreeId: 'wt-1',
    paneKey: 'pane-1',
    prompt,
    ...extra
  }
}

describe('ConnectorPromptCards', () => {
  it('marks a card settled before retiring when its prompt is answered mid-post', async () => {
    const cards = new ConnectorPromptCards<TestCard>((card) => card.id)
    const prompt = makePrompt('prompt-1')
    let resolvePost!: (card: TestCard | null) => void
    let settledInsideRetire = false
    const onShown = vi.fn()
    const retire = vi.fn((retired: readonly TestCard[]) => {
      settledInsideRetire = retired.every((card) => cards.isSettled(card.id))
      return Promise.resolve()
    })
    const ops: PromptCardOps<TestCard> = {
      post: () =>
        new Promise<TestCard | null>((resolve) => {
          resolvePost = resolve
        }),
      retire,
      onShown
    }

    const postPromise = cards.handle(promptEvent(prompt), ops)
    await cards.handle(promptEvent(prompt, { answered: true, answeredWith: 'Allow' }), ops)
    resolvePost({ id: 'card-1' })
    await postPromise

    expect(settledInsideRetire).toBe(true)
    expect(cards.isSettled('card-1')).toBe(true)
    expect(cards.find('card-1')).toBeUndefined()
    expect(onShown).not.toHaveBeenCalled()
    expect(retire).toHaveBeenCalledWith([{ id: 'card-1' }], {
      kind: 'answered',
      answeredWith: 'Allow'
    })
  })

  it('keeps a mid-post retired card settled even if ops.retire rejects', async () => {
    const cards = new ConnectorPromptCards<TestCard>((card) => card.id)
    const prompt = makePrompt('prompt-2')
    let resolvePost!: (card: TestCard | null) => void
    const onShown = vi.fn()
    const ops: PromptCardOps<TestCard> = {
      post: () =>
        new Promise<TestCard | null>((resolve) => {
          resolvePost = resolve
        }),
      retire: vi.fn(() => Promise.reject(new Error('retire failed'))),
      onShown
    }

    const postPromise = cards.handle(promptEvent(prompt), ops)
    await cards.handle(promptEvent(prompt, { closed: true }), ops)
    resolvePost({ id: 'card-2' })

    await expect(postPromise).rejects.toThrow('retire failed')
    expect(cards.isSettled('card-2')).toBe(true)
    expect(cards.find('card-2')).toBeUndefined()
    expect(onShown).not.toHaveBeenCalled()
  })

  it('marks an older card settled when superseded by a newer prompt mid-post', async () => {
    const cards = new ConnectorPromptCards<TestCard>((card) => card.id)
    const first = makePrompt('prompt-old')
    const second = makePrompt('prompt-new')
    let resolveFirstPost!: (card: TestCard | null) => void
    const retire = vi.fn(() => Promise.resolve())
    const onShown = vi.fn()
    const ops: PromptCardOps<TestCard> = {
      post: (prompt) => {
        if (prompt.promptId === first.promptId) {
          return new Promise<TestCard | null>((resolve) => {
            resolveFirstPost = resolve
          })
        }
        return Promise.resolve({ id: 'card-new' })
      },
      retire,
      onShown
    }

    const firstPost = cards.handle(promptEvent(first), ops)
    await cards.handle(promptEvent(second), ops)
    resolveFirstPost({ id: 'card-old' })
    await firstPost

    expect(cards.isSettled('card-old')).toBe(true)
    expect(cards.find('card-old')).toBeUndefined()
    expect(cards.find('card-new')).toEqual({ id: 'card-new' })
    expect(onShown).toHaveBeenCalledTimes(1)
    expect(onShown).toHaveBeenCalledWith('prompt-new')
    expect(retire).toHaveBeenCalledWith([{ id: 'card-old' }], { kind: 'closed' })
  })
})
