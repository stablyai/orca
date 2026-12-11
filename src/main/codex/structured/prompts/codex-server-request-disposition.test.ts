import { describe, expect, it, vi } from 'vitest'
import { disposeCodexServerRequest } from './codex-server-request-disposition'
import { CODEX_USER_INPUT_METHOD, CodexPromptRegistry } from './codex-prompt-registry'
import { CODEX_USER_INPUT_LIMIT_REFUSAL } from './codex-prompt-registry-bounds'
import { codexQuestionItems } from './codex-structured-prompt-items'

function options(count: number): { label: string }[] {
  return Array.from({ length: count }, (_, index) => ({ label: `Option ${index + 1}` }))
}

function ask(questions: unknown[]) {
  const registry = new CodexPromptRegistry()
  const connection = { respond: vi.fn(), respondWithError: vi.fn() }
  const params = { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-1', questions }
  const disposition = disposeCodexServerRequest(registry, connection, {
    id: 7,
    method: CODEX_USER_INPUT_METHOD,
    params
  })
  return { disposition, connection, registry, params }
}

describe('a Codex question the card cannot show whole', () => {
  it.each([
    ['more than 64 options', [{ id: 'q1', question: 'Pick one', options: options(65) }]],
    [
      'a question with no text',
      [
        { id: 'q1', question: 'Pick one', options: options(2) },
        { id: 'q2', question: '', header: '', options: options(2) }
      ]
    ],
    [
      'more than 64 questions',
      Array.from({ length: 65 }, (_, index) => ({ id: `q${index + 1}`, question: 'Why?' }))
    ]
  ])('is refused with a reason when it has %s', (_, questions) => {
    const { disposition, connection, registry } = ask(questions)

    expect(disposition.kind).toBe('responded')
    expect(connection.respondWithError).toHaveBeenCalledWith(
      7,
      -32001,
      CODEX_USER_INPUT_LIMIT_REFUSAL
    )
    expect(registry.sizes.prompts).toBe(0)
  })

  it('still becomes a card with every option at the limit', () => {
    // An entry with no label is not an option the card shows, so it does not count.
    const { disposition, connection, params } = ask([
      { id: 'q1', question: 'Pick one', options: [...options(64), { description: 'no label' }] }
    ])

    expect(disposition.kind).toBe('prompt')
    expect(connection.respondWithError).not.toHaveBeenCalled()
    const [item] = codexQuestionItems({ threadId: 'thread-1', promptKey: 'item-1', params })
    expect(item?.body.options).toHaveLength(64)
  })
})
