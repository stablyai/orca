import { expect, it, vi } from 'vitest'
import type { RpcContext } from '../core'
import { WEBHOOK_METHODS } from './webhooks'

it.each([
  ['webhooks.rotate', 1],
  ['webhooks.secret', 1],
  ['webhooks.list', 0]
])('%s tells every client %i times', async (name, told) => {
  const notifyConnectorStatusChanged = vi.fn()
  const answer = async () => ({})
  const context = {
    runtime: {
      getWebhooks: () => ({ rotate: answer, setSecret: answer, list: answer }),
      notifyConnectorStatusChanged
    }
  }
  const method = WEBHOOK_METHODS.find((entry) => entry.name === name)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stubbed service reads no params.
  const params = { hookId: 'h1', botId: 'b1' } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers read only the two runtime members above.
  await method.handler(params, context as unknown as RpcContext)
  expect(notifyConnectorStatusChanged).toHaveBeenCalledTimes(told)
})
