import { describe, expect, it } from 'vitest'
import { launchRestoreOf, launchStackOf, readLaunchRouteSnapshot } from './launch-route-snapshot'
import { trailOf } from './route-trail'

const CHAT = '/h/host-1/session/repo%3A%3A%2Fwt%2Fchat?standalone=1'
const WORKER = '/h/host-1/session/repo%3A%3A%2Fwt%2Fworker?paneKey=tab-1%3Aleaf'

describe('launch route snapshot', () => {
  it('keeps the path that led to a worker and drops the taps that opened it', () => {
    const state = {
      routes: [
        {
          name: '__root',
          state: {
            routes: [
              { name: 'index' },
              {
                name: 'h',
                state: {
                  routes: [
                    {
                      name: '[hostId]/session/[worktreeId]',
                      params: {
                        hostId: 'host-1',
                        worktreeId: 'repo::/wt/chat',
                        standalone: '1',
                        openIntent: '1',
                        paneKey: 'spent',
                        botItem: 'item-7'
                      }
                    }
                  ]
                }
              },
              { name: 'settings' }
            ]
          }
        }
      ]
    }
    expect(launchStackOf(state)).toEqual([CHAT])
    const trail = trailOf(
      [
        {
          key: 'a',
          name: '[hostId]/session/[worktreeId]',
          params: { hostId: 'host-1', worktreeId: 'repo::/wt/chat', standalone: '1' }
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
  })

  it('restores only a readable stack whose hosts are still paired, and not over an explicit link', () => {
    const raw = JSON.stringify({ stack: [CHAT], trails: { k: [CHAT, WORKER] }, attempts: 1 })
    const snapshot = readLaunchRouteSnapshot(raw)
    expect(snapshot).toEqual({ stack: [CHAT], trails: { k: [CHAT, WORKER] }, attempts: 1 })
    const known = new Set(['host-1'])
    expect(launchRestoreOf({ snapshot, explicitLaunch: false, knownHostIds: known })).toBe(snapshot)
    expect(launchRestoreOf({ snapshot, explicitLaunch: true, knownHostIds: known })).toBeNull()
    expect(
      launchRestoreOf({ snapshot, explicitLaunch: false, knownHostIds: new Set(['other']) })
    ).toBeNull()
    // Two launches that never settled: the stored screen is not reopened a third time.
    expect(
      launchRestoreOf({
        snapshot: { ...snapshot!, attempts: 2 },
        explicitLaunch: false,
        knownHostIds: known
      })
    ).toBeNull()
    expect(readLaunchRouteSnapshot('{"stack":["https://evil.example/x"],"trails":{}}')).toBeNull()
    expect(readLaunchRouteSnapshot('not json')).toBeNull()
  })
})
