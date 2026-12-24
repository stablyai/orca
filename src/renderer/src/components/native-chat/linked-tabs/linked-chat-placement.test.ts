import { expect, it } from 'vitest'
import { createPlacementQueue, placementKey } from './linked-chat-placement'
import type { ChatTabTarget, ChatReference } from '@/lib/agent-session/linked-chat-reference'

const ref: ChatReference = {
  owner: 'runtime:build',
  source: 'project',
  id: 'source-tab',
  session: 'run',
  destination: 'project',
  destinationHost: 'local'
}
const first: ChatTabTarget = { hostId: 'local', worktreeId: 'project', groupId: 'left' }
const last = { ...first, groupId: 'right' }

it('joins overlapping drops and opens, honoring the last group and releasing the key after settlement', () => {
  const queue = createPlacementQueue()
  const finishes: (() => ChatTabTarget)[] = []
  const begin = (finish: () => ChatTabTarget) => {
    finishes.push(finish)
  }
  for (const key of [placementKey({ ...ref, id: undefined }), placementKey(ref)]) {
    queue(key, first, begin)
    queue(key, last, begin)
    expect(finishes).toHaveLength(1)
    expect(finishes.pop()?.().groupId).toBe('right')
    queue(key, first, begin)
    expect(finishes.pop()?.().groupId).toBe('left')
  }
})

it('isolates views across hosts and source tabs even with colliding workspace and session IDs', () => {
  const queue = createPlacementQueue()
  const finishes: (() => ChatTabTarget)[] = []
  for (const item of [
    ref,
    { ...ref, owner: 'runtime:other' as const },
    { ...ref, destinationHost: 'runtime:other' as const },
    { ...ref, id: 'another' }
  ]) {
    queue(placementKey(item), { ...first, hostId: item.destinationHost }, (finish) => {
      finishes.push(finish)
    })
  }
  expect(finishes.map((finish) => finish().hostId)).toEqual([
    'local',
    'local',
    'runtime:other',
    'local'
  ])
})
