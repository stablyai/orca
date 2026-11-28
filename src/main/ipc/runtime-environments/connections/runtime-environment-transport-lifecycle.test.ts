import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  closeCachedOrKeepForRetry,
  noteRuntimeEnvironmentTransportCreated,
  onRuntimeEnvironmentTransportCreated
} from './runtime-environment-transport-lifecycle'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('closing a cached transport', () => {
  it('keeps a transport whose close throws, so a retry can still finish closing it', () => {
    const cache = new Map([['server', { attempts: 0 }]])
    const close = (cached: { attempts: number }): void => {
      cached.attempts += 1
      if (cached.attempts === 1) {
        throw new Error('socket busy')
      }
    }

    expect(() => closeCachedOrKeepForRetry(cache, 'server', close)).toThrow('socket busy')
    expect(cache.has('server')).toBe(true)

    closeCachedOrKeepForRetry(cache, 'server', close)
    expect(cache.has('server')).toBe(false)
  })

  it('never puts a failed transport back over its replacement', () => {
    const cache = new Map([['server', 'old']])

    expect(() =>
      closeCachedOrKeepForRetry(cache, 'server', () => {
        cache.set('server', 'new')
        throw new Error('socket busy')
      })
    ).toThrow('socket busy')

    expect(cache.get('server')).toBe('new')
  })
})

describe('announcing a new transport', () => {
  it('reaches every listener even when one throws, and never throws into its opener', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const heard: string[] = []
    const stops = [
      onRuntimeEnvironmentTransportCreated(() => {
        throw new Error('listener failed')
      }),
      onRuntimeEnvironmentTransportCreated((environmentId) => heard.push(environmentId))
    ]

    expect(() => noteRuntimeEnvironmentTransportCreated('server')).not.toThrow()
    expect(heard).toEqual(['server'])
    stops.forEach((stop) => stop())
  })
})
