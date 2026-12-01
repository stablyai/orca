import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it } from 'vitest'
import {
  hasResourceViewLease,
  resetResourceViewLeasesForTest,
  setResourceViewLease
} from './resource-view-leases'

function renderer(id: number) {
  const events = new EventEmitter()
  let destroyed = false
  return {
    id,
    isDestroyed: () => destroyed,
    on: (event: string, listener: () => void) => events.on(event, listener),
    once: (event: string, listener: () => void) => events.once(event, listener),
    emit: (event: string) => {
      destroyed ||= event === 'destroyed'
      events.emit(event)
    },
    listenerCount: (event: string) => events.listenerCount(event)
  }
}

afterEach(() => {
  resetResourceViewLeasesForTest()
})

describe('resource view leases', () => {
  it('holds while any renderer’s view shows and ends when its view closes', () => {
    const a = renderer(1)
    const b = renderer(2)
    setResourceViewLease(a, true)
    setResourceViewLease(b, true)
    setResourceViewLease(a, false)
    expect(hasResourceViewLease()).toBe(true)
    setResourceViewLease(b, false)
    expect(hasResourceViewLease()).toBe(false)
  })

  it.each(['render-process-gone', 'did-navigate', 'destroyed'])(
    'ends when the renderer goes away (%s), with no timeout involved',
    (event) => {
      const a = renderer(1)
      setResourceViewLease(a, true)
      a.emit(event)
      expect(hasResourceViewLease()).toBe(false)
    }
  )

  it('watches each renderer once however often its view toggles', () => {
    const a = renderer(1)
    for (let i = 0; i < 5; i++) {
      setResourceViewLease(a, true)
      setResourceViewLease(a, false)
    }
    expect(a.listenerCount('render-process-gone')).toBe(1)
    expect(a.listenerCount('destroyed')).toBe(1)
  })
})
