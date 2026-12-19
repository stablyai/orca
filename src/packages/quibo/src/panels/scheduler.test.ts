import { describe, expect, it } from 'vitest'
import { createFetchScheduler, type ScheduledPanel } from './scheduler'

const panel = (name: string, extra: Partial<ScheduledPanel> = {}): ScheduledPanel => ({
  name,
  label: name,
  pollSeconds: 5,
  refreshSeconds: 60,
  backgroundSeconds: 60,
  ...extra
})

describe('panel fetch scheduler', () => {
  it('never fetches a cost panel unasked, caps fetches at two and waits out the TTL', async () => {
    let time = 0
    const started: string[] = []
    const finish: (() => void)[] = []
    const hub = {
      root: '/hub',
      fetch: (name: string) => {
        started.push(name)
        return new Promise<void>((resolve) => finish.push(resolve))
      }
    }
    const scheduler = createFetchScheduler({ now: () => time })
    const panels = [panel('paid', { cost: 'claude' }), panel('a'), panel('b'), panel('c')]
    const drain = async (): Promise<void> => {
      finish.splice(0).forEach((done) => done())
      await new Promise((resolve) => setTimeout(resolve))
    }

    scheduler.tick(hub, panels, 'paid')
    scheduler.tick(hub, panels, 'paid')
    expect(started).toEqual(['a', 'b'])
    expect(scheduler.request(hub, 'paid')).toBe(false)

    await drain()
    scheduler.tick(hub, panels, 'paid')
    expect(started).toEqual(['a', 'b', 'c'])

    await drain()
    time = 59_999
    scheduler.tick(hub, panels, 'paid')
    expect(started).toHaveLength(3)
    expect(scheduler.request(hub, 'paid')).toBe(true)
    expect(started).toEqual(['a', 'b', 'c', 'paid'])
  })
})
