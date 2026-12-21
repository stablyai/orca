import { describe, expect, it } from 'vitest'
import { readTrail, trailOf } from './route-trail'

const CHAT = '/h/host-1/session/repo%3A%3A%2Fwt%2Fchat?standalone=1'
const WORKER = '/h/host-1/session/repo%3A%3A%2Fwt%2Fworker?paneKey=tab-1%3Aleaf'

describe('route trail', () => {
  it('keeps the path that led to a worker and drops the taps that opened it', () => {
    const trail = trailOf(
      [
        {
          key: 'a',
          name: '[hostId]/session/[worktreeId]',
          params: {
            hostId: 'host-1',
            worktreeId: 'repo::/wt/chat',
            standalone: '1',
            openIntent: '1',
            paneKey: 'spent',
            botItem: 'item-7'
          }
        },
        {
          key: 'b',
          name: '[hostId]/session/[worktreeId]',
          params: { hostId: 'host-1', worktreeId: 'repo::/wt/worker', paneIntent: 'x-1' }
        }
      ],
      (key) => (key === 'b' ? 'tab-1:leaf' : null)
    )
    expect(trail).toEqual([CHAT, WORKER])
    expect(readTrail(trail)).toEqual([CHAT, WORKER])
    expect(readTrail(['https://evil.example/x'])).toBeNull()
    // A param that is not a string cannot be an href: the whole stack is unreported, not a shorter one.
    expect(
      trailOf([{ key: 'a', name: '[hostId]/index', params: { hostId: 'host-1', odd: { a: 1 } } }])
    ).toBeNull()
  })
})
