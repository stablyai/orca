import { expect, it } from 'vitest'
import type { WebRuntimeRequestRoute } from './web-runtime-subscription-contract'
import { WebRuntimeSubscriptionRegistry } from './web-runtime-subscription-registry'

// Wrong machine: replayed to a server that doesn't relay, the watch would read that server's files.
it('ends a relayed file watch with its socket instead of replaying it', () => {
  const sent: unknown[] = []
  const closed: string[] = []
  let id = 0
  const registry = new WebRuntimeSubscriptionRegistry({
    deviceToken: 'token',
    nextId: () => `replay-${++id}`,
    sendEncrypted: (message) => sent.push(message) > 0
  })
  const watch = (name: string, route?: WebRuntimeRequestRoute): void => {
    registry.subscriptions.set(name, {
      id: name,
      method: 'files.watch',
      params: { worktree: name },
      ...(route ? { route } : {}),
      callbacks: { onResponse: () => {}, onClose: () => closed.push(name) },
      needsReplay: false,
      awaitingFirstResponse: false
    })
  }
  watch('on-server')
  watch('on-shared-host', { executionHost: 'runtime:vm' })

  registry.handleInterrupted()
  registry.replayInterrupted()

  expect(closed).toEqual(['on-shared-host'])
  expect(sent).toEqual([
    {
      id: 'replay-1',
      deviceToken: 'token',
      method: 'files.watch',
      params: { worktree: 'on-server' }
    }
  ])
})
