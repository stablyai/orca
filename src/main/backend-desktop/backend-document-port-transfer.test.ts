import { expect, it } from 'vitest'
import { createMockPortPair, openDocument } from './backend-document-port-test-harness'

it('rejects and closes ports smuggled on an unrelated call or a companion start', async () => {
  for (const role of ['main', 'popout'] as const) {
    const { rpc } = openDocument(role)
    const transfer = createMockPortPair().rendererSide
    const channel = role === 'main' ? 'git:status' : 'speech:startDictation'
    // Force the transfer through the wait queue as well as immediate delivery.
    const busy =
      role === 'main'
        ? Array.from({ length: 256 }, () =>
            rpc.call('runtime-ipc.invoke', { channel: 'git:status', args: [] })
          )
        : []
    const call = rpc.call('runtime-ipc.invoke', { channel, args: [] }, undefined, { transfer })
    await expect(call).rejects.toThrow('Invalid document port transfer')
    await Promise.all(busy)
    expect(transfer.closed).toBe(true)
    rpc.close()
  }
})
