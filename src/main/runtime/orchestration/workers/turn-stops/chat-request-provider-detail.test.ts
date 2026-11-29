import { expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { chatRequestError } from './chat-worker-error-words'
import { classifyChatProviderError } from './chat-provider-error-class'

const SENTENCE = "Codex couldn't finish this response. Open Details for more information."
const DROPPED =
  'stream disconnected before completion: Upstream websocket closed before response.completed'
const turn = { itemId: 'turn-1', body: { kind: 'turn', turnId: 't1', state: 'completed' } }
const row = (failure: unknown) => ({
  itemId: 'row-1',
  body: { kind: 'status', tone: 'error', text: SENTENCE, failure },
  turnScope: { kind: 'turn', turnItemId: 'turn-1' }
})
const rejection = {
  clientMessageId: 'm1',
  dispatchState: 'rejected',
  reason: 'The agent stopped before this message was sent.',
  rejection: agentSessionFailureFact('providerExited', {
    detail: { text: DROPPED, audience: 'log' }
  }),
  answeredInTurn: { turnItemId: 'turn-1', via: 'start' }
}

function read(items: unknown[], submissions: unknown[] = []) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chatRequestError reads only these item and submission fields.
  const snapshot = { items, submissions } as never
  const error = chatRequestError(snapshot, { kind: 'turn', id: 'turn-1' })
  return {
    error,
    named: error && classifyChatProviderError({ kind: error.kind, detail: error.providerDetail })
  }
}

it("names a provider failure from the failed turn's own provider words", () => {
  const { error, named } = read([
    turn,
    row(
      agentSessionFailureFact('providerResponseFailed', {
        detail: { text: DROPPED, audience: 'log' }
      })
    )
  ])
  expect(error?.providerDetail).toBe(DROPPED)
  expect(named).toBe('provider_stream_disconnected')
})

it("never names one from a related rejection's borrowed detail", () => {
  const { error, named } = read(
    [turn, row(agentSessionFailureFact('providerResponseFailed'))],
    [rejection]
  )
  // The mail still shows the related words as detail, but they do not classify the failure.
  expect(error?.detail).toBe(DROPPED)
  expect(error?.providerDetail).toBeUndefined()
  expect(named).toBeNull()
})
