import { expect, it } from 'vitest'
import { createCodexJournalTranslator } from './codex-structured-journal-translation'

function rowFor(message: string, threadId = 'primary'): string | undefined {
  let text: string | undefined
  const translator = createCodexJournalTranslator({
    primaryThreadId: () => 'primary',
    model: () => 'gpt-5.4',
    sink: {
      appendItem: (_identity, body) => {
        text = body.kind === 'status' ? body.text : text
      },
      appendTombstone: () => {},
      publish: () => {}
    }
  })
  translator.handle({
    type: 'notification',
    sessionId: 's1',
    threadId,
    method: 'error',
    params: {
      threadId,
      turnId: 'turn-1',
      willRetry: false,
      error: { message, codexErrorInfo: 'modelNotFound', additionalDetails: null }
    }
  })
  translator.dispose()
  return text
}

it('names the model Codex rejected, else the primary thread’s own', () => {
  const sentence = (model: string) =>
    `Codex couldn't use ${model}. Pick another model and send again.`

  expect(
    rowFor("The 'gpt-6' model is not supported when using Codex with a ChatGPT account.")
  ).toBe(sentence('gpt-6'))
  expect(
    rowFor('The model `openai/gpt-6.3:x` does not exist or you do not have access to it.', 'child')
  ).toBe(sentence('openai/gpt-6.3:x'))

  // A model the message only suggests is not the rejected one.
  const suggestion = "Unavailable. Use the 'gpt-5' model instead."
  expect(rowFor(suggestion)).toBe(sentence('gpt-5.4'))
  expect(rowFor(suggestion, 'child')).toBe(sentence('the selected model'))
})
