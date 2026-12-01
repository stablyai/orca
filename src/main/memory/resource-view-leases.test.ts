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

const shown = (): boolean => true

afterEach(() => {
  resetResourceViewLeasesForTest()
})

describe('resource view leases', () => {
  it('holds while any renderer’s view shows and ends when its view closes', () => {
    const a = renderer(1)
    const b = renderer(2)
    setResourceViewLease(a, true, 1, shown)
    setResourceViewLease(b, true, 1, shown)
    setResourceViewLease(a, false, 2, shown)
    expect(hasResourceViewLease()).toBe(true)
    setResourceViewLease(b, false, 2, shown)
    expect(hasResourceViewLease()).toBe(false)
  })

  it('a late close from an older call cannot end a newer open (hide, minimize, unmount)', () => {
    const a = renderer(1)
    setResourceViewLease(a, true, 1, shown)
    setResourceViewLease(a, true, 3, shown)
    expect(setResourceViewLease(a, false, 2, shown)).toBe(false)
    expect(hasResourceViewLease()).toBe(true)
    expect(setResourceViewLease(a, false, 4, shown)).toBe(true)
    expect(hasResourceViewLease()).toBe(false)
  })

  it.each(['render-process-gone', 'did-navigate', 'unresponsive', 'destroyed'])(
    'ends on %s, with no timeout, and a new document counts from 1 again',
    (event) => {
      const a = renderer(1)
      setResourceViewLease(a, true, 7, shown)
      a.emit(event)
      expect(hasResourceViewLease()).toBe(false)
      if (event !== 'destroyed') {
        expect(setResourceViewLease(a, true, 1, shown)).toBe(true)
        expect(hasResourceViewLease()).toBe(true)
      }
    }
  )

  it('watches each renderer once however often its view toggles', () => {
    const a = renderer(1)
    for (let i = 1; i <= 10; i++) {
      setResourceViewLease(a, i % 2 === 1, i, shown)
    }
    expect(a.listenerCount('render-process-gone')).toBe(1)
    expect(a.listenerCount('destroyed')).toBe(1)
  })

  it('counts only while its window is shown, read by main without waiting on the renderer', () => {
    const a = renderer(1)
    let windowShown = true
    setResourceViewLease(a, true, 1, () => windowShown)
    expect(hasResourceViewLease()).toBe(true)
    // Hidden or minimized, with no close from a possibly frozen renderer.
    windowShown = false
    expect(hasResourceViewLease()).toBe(false)
  })
})
