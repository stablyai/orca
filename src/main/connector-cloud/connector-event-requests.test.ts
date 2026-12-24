import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConnectorEvent } from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorFailure } from './connector-cloud-request'
import { ConnectorEventRequests } from './connector-event-requests'
import type { ConnectorTurnEvents } from './connector-turn-events'

const refusal = (message: string): ConnectorFailure => ({
  ok: false,
  status: 400,
  error: 'invalid_request',
  retryAfterMs: null,
  message
})

function requestsAnswering(answers: (ConnectorFailure | null)[]) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a v1 hello is all posting reads of the turn events.
  const events = { requestVersion: () => 1 } as unknown as ConnectorTurnEvents
  return new ConnectorEventRequests({
    events,
    watch: () => () => {},
    observe: () => {},
    flush: () => {},
    post: async () => answers.shift() ?? null,
    rejected: () => null
  })
}

describe('events batches the cloud refuses as invalid', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('warn once per distinct refusal until a batch lands', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const requests = requestsAnswering([
      refusal('prompt.promptId: too long'),
      refusal('prompt.promptId: too long'),
      refusal('prompt.options: too many'),
      refusal('prompt.options: too many'),
      null,
      refusal('prompt.options: too many')
    ])
    const events: ConnectorEvent[] = []
    for (let seq = 1; seq <= 6; seq += 1) {
      await requests.post(events, 1, seq)
    }
    expect(warn.mock.calls.map(([, details]) => details)).toEqual([
      expect.objectContaining({ message: 'prompt.promptId: too long' }),
      expect.objectContaining({ message: 'prompt.options: too many' }),
      expect.objectContaining({ message: 'prompt.options: too many' })
    ])
  })
})
