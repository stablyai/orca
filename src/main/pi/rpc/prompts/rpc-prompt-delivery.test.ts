import { expect, it } from 'vitest'
import { PiRpcPromptDelivery } from './rpc-prompt-delivery'

it('ending during preparation settles only the prompt whose write started as uncertain', async () => {
  const late: string[] = []
  const delivery = new PiRpcPromptDelivery({
    send: async () => {},
    accepted: () => {},
    commandOnly: () => {},
    rejectedAfterAcceptance: () => {},
    settled: (id, outcome) => late.push(`${id}/${outcome.state}`),
    failed: (error) => {
      throw error
    }
  })
  await delivery.submit('written', 1, { type: 'prompt' })
  const stop = new Error('Stop')
  const cancelled = delivery.submit('cancelled', 2, { type: 'prompt' }, async () => {
    throw stop
  })
  const controller = new AbortController()
  const stopped = delivery.submit(
    'stopped',
    3,
    { type: 'prompt' },
    async () => controller.abort(stop),
    controller.signal
  )
  const closed = delivery.submit('preparing', 4, { type: 'prompt' }, async () => delivery.end())
  await expect(cancelled).rejects.toBe(stop)
  await expect(stopped).rejects.toBe(stop)
  await expect(closed).resolves.toMatchObject({
    state: 'rejected',
    rejection: { kind: 'providerExited', neverReachedAgent: true }
  })
  expect(late).toEqual(['written/unknown'])
})
