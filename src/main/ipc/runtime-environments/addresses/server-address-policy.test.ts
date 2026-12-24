import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RuntimeHostStatusOwner } from '../../../../shared/remote-runtime/host-status/runtime-host-status-owner'
import { hostKeyMismatchError } from '../../../../shared/remote-runtime/requests/remote-runtime-request-frames'
import { ServerAddressPolicy } from './server-address-policy'
import { serverLink } from './server-link'

// 'lan' is preferred, 'relay' is the fallback.
const answering = new Set<string>()
const silent = new Set<string>()
let busy = false
let linkAnswers = false
let probed: string[] = []
let moves: string[] = []
let policy: ServerAddressPolicy<string>

function start(pinnedId: string | null = null): void {
  policy = new ServerAddressPolicy(['lan', 'relay'], pinnedId, {
    probe: (id, signal) => {
      probed.push(id)
      if (silent.has(id)) {
        return new Promise((resolve) => signal.addEventListener('abort', () => resolve(null)))
      }
      return Promise.resolve(answering.has(id) ? `status from ${id}` : null)
    },
    linkAnswers: async () => linkAnswers,
    moveTo: (id, _answer, lost) => {
      if (busy && !lost) {
        return false
      }
      moves.push(id)
      // The control socket drops and comes back, as it does when it is redialed.
      policy.linkChanged('down')
      setTimeout(() => policy.linkChanged('up'), 200)
      return true
    }
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  answering.clear()
  silent.clear()
  busy = false
  linkAnswers = false
  probed = []
  moves = []
})

afterEach(() => {
  policy.stop()
  vi.useRealTimers()
})

async function moveToRelay(): Promise<void> {
  start()
  policy.linkChanged('up')
  answering.add('relay')
  policy.linkChanged('down')
  await vi.advanceTimersByTimeAsync(1_000)
  expect(moves).toEqual(['relay'])
  moves = []
  probed = []
}

it('falls back without waiting out a preferred address that never answers', async () => {
  start()
  policy.linkChanged('connecting')
  silent.add('lan')
  answering.add('relay')
  await vi.advanceTimersByTimeAsync(3_100)
  expect(moves).toEqual(['relay'])
})

it('uses the preferred address when both answer, even if it answers last', async () => {
  start()
  answering.add('lan').add('relay')
  policy.linkChanged('down')
  await vi.advanceTimersByTimeAsync(100)
  expect(moves).toEqual(['lan'])
})

it('returns to a better address only after it answers twice', async () => {
  await moveToRelay()
  answering.add('lan')
  await vi.advanceTimersByTimeAsync(61_000)
  expect(moves).toEqual([])
  answering.delete('lan')
  await vi.advanceTimersByTimeAsync(10_000)
  expect(moves).toEqual([])
  answering.add('lan')
  await vi.advanceTimersByTimeAsync(66_000)
  expect(moves).toEqual(['lan'])
})

it('leaves a working connection alone while requests are in flight', async () => {
  await moveToRelay()
  answering.add('lan')
  busy = true
  await vi.advanceTimersByTimeAsync(120_000)
  expect(moves).toEqual([])
  busy = false
  await vi.advanceTimersByTimeAsync(70_000)
  expect(moves).toEqual(['lan'])
})

it('leaves a link that a network change cut off, though it still looks up', async () => {
  start()
  policy.linkChanged('up')
  silent.add('lan')
  answering.add('relay')
  busy = true
  policy.networkChanged()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(moves).toEqual(['relay'])
})

it('keeps requests on a live link whose address is slow to sign in to', async () => {
  await moveToRelay()
  await vi.advanceTimersByTimeAsync(1_000)
  answering.add('lan')
  silent.add('relay')
  linkAnswers = true
  busy = true
  policy.networkChanged()
  await vi.advanceTimersByTimeAsync(20_000)
  // Reordering is no reason to doubt the link at all.
  linkAnswers = false
  policy.configure(['relay', 'lan'], null)
  await vi.advanceTimersByTimeAsync(20_000)
  expect(moves).toEqual([])
})

it('leaves an address where another Orca server answers', async () => {
  start()
  answering.add('relay')
  const owner = new RuntimeHostStatusOwner({
    environmentId: 'server',
    pairingRevision: 1,
    request: () => Promise.reject(hostKeyMismatchError()),
    verified: () => true,
    publish: (snapshot) => policy.linkChanged(serverLink(snapshot))
  })
  owner.activate()
  await vi.advanceTimersByTimeAsync(5_000)
  owner.dispose()
  expect(moves).toEqual(['relay'])
})

it('checks nothing once a single address is left', async () => {
  await moveToRelay()
  policy.configure(['relay'], null)
  policy.networkChanged()
  policy.linkChanged('down')
  await vi.advanceTimersByTimeAsync(300_000)
  expect({ moves, probed }).toEqual({ moves: [], probed: [] })
})

it('switches to a pinned address at once, whether or not it answers', async () => {
  start()
  policy.linkChanged('down')
  await vi.advanceTimersByTimeAsync(1_000)
  silent.add('relay')
  policy.configure(['lan', 'relay'], 'relay')
  await vi.advanceTimersByTimeAsync(0)
  expect(moves).toEqual(['relay'])
})

it('keeps to a pinned address when it is down and another one answers', async () => {
  start('lan')
  answering.add('relay')
  policy.linkChanged('up')
  policy.linkChanged('down')
  await vi.advanceTimersByTimeAsync(300_000)
  expect(policy.activeId).toBe('lan')
  expect({ moves, probed }).toEqual({ moves: [], probed: [] })
})

it('stops trying addresses once the server is disconnected or refuses this computer', async () => {
  start()
  policy.linkChanged('down')
  await vi.advanceTimersByTimeAsync(10_000)
  policy.linkChanged('off')
  probed = []
  answering.add('relay')
  await vi.advanceTimersByTimeAsync(300_000)
  expect({ moves, probed }).toEqual({ moves: [], probed: [] })
})
