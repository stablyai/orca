import { describe, expect, it } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { LogicalClientCutoverError } from '../../transport/connection/logical-client-cutover-error'
import { LogicalClientSuspendedError } from '../../transport/connection/logical-client-suspended-error'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { sendReplayingAmbiguousDelivery } from './replay-on-ambiguous-delivery'

describe('sendReplayingAmbiguousDelivery', () => {
  it.each([
    ['suspended', () => new LogicalClientSuspendedError()],
    ['cutover past the retry budget', () => new LogicalClientCutoverError()]
  ])('rejects with the lost reply when a replay is never sent (%s)', async (_label, unsent) => {
    const lost = markRpcDeliveryUnknown(new Error('Socket closed'))
    const pending = sendReplayingAmbiguousDelivery(
      createFakeRpcClient(),
      async ({ replayOnly }) => {
        throw replayOnly ? unsent() : lost
      },
      { kind: 'durable' }
    )

    await expect(pending).rejects.toBe(lost)
  })
})
