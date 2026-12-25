import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const recorded: { name: string; data?: Record<string, unknown> }[] = []
vi.mock('../../crash-reporting/breadcrumbs/durable-crash-breadcrumb', () => ({
  recordCoalescedDurableCrashBreadcrumb: (crumb: {
    name: string
    data?: Record<string, unknown>
  }) => recorded.push(crumb)
}))

const { trackSecondaryWindowUnresponsive } = await import('./unresponsive-transition-trace')

describe('trackSecondaryWindowUnresponsive', () => {
  beforeEach(() => {
    recorded.length = 0
  })

  it('does not carry a crashed renderer hang into the reloaded renderer', () => {
    vi.useFakeTimers({ now: 0 })
    const window = Object.assign(new EventEmitter(), { id: 7, webContents: new EventEmitter() })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tracker only uses id, on() and webContents.on().
    trackSecondaryWindowUnresponsive(window as unknown as BrowserWindow, 'detached')

    window.emit('unresponsive')
    vi.setSystemTime(60_000)
    window.webContents.emit('render-process-gone')
    vi.setSystemTime(100_000)
    window.emit('unresponsive')
    vi.setSystemTime(103_000)
    window.emit('responsive')

    expect(recorded.at(-1)).toMatchObject({
      name: 'renderer_responsive',
      data: { hungForMs: 3_000 }
    })
    vi.useRealTimers()
  })
})
