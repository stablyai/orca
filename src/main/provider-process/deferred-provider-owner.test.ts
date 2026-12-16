import { once } from 'node:events'
import { Socket } from 'node:net'
import { PassThrough, Readable } from 'node:stream'
import { assert, expect, it } from 'vitest'
import { DeferredProviderOwner } from './deferred-provider-owner'
import { readBootstrapStatus } from './provider-bootstrap-status'

it('rejects bootstrap if its status pipe closes before the other pipes arrive', async () => {
  const owner = new DeferredProviderOwner()
  const status = owner.stdio[5]
  assert.instanceOf(status, Readable)
  const bootstrap = readBootstrapStatus(status)
  const socket = new Socket()
  const closed = once(socket, 'close')
  socket.destroy()
  await closed
  const endpoints = new Map(
    [1, 2, 3, 4, 5, 6, 7].map((fd) => [fd, fd === 5 ? socket : new PassThrough()] as const)
  )
  try {
    owner.attach(400, endpoints)
    expect(status.destroyed).toBe(true)
    await expect(bootstrap.initial).rejects.toThrow('Invalid provider bootstrap status')
  } finally {
    for (const stream of [...owner.stdio, ...endpoints.values()]) {
      stream?.on('error', () => {})
      stream?.destroy()
    }
  }
})
