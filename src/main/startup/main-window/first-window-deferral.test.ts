import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electronApp = new EventEmitter()

vi.mock('electron', () => ({ app: electronApp }))
vi.mock('../../browser/hidden-helper-window', () => ({ isHiddenHelperContents: () => false }))

describe('runAfterFirstWindowShown', () => {
  beforeEach(() => {
    vi.resetModules()
    electronApp.removeAllListeners()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('runs deferred tasks in order, one per event-loop turn, after first paint', async () => {
    const { runAfterFirstWindowShown } = await import('./first-window-deferral')
    let turn = 0
    let counting = true
    const countTurns = (): void => {
      turn += 1
      if (counting) {
        setImmediate(countTurns)
      }
    }
    const ranAt: [string, number][] = []
    for (const name of ['a', 'b', 'c']) {
      runAfterFirstWindowShown(() => ranAt.push([name, turn]), 60_000)
    }
    const window = Object.assign(new EventEmitter(), { webContents: {} })
    electronApp.emit('browser-window-created', {}, window)
    setImmediate(countTurns)
    window.emit('ready-to-show')
    expect(ranAt).toEqual([])

    await vi.waitFor(() => expect(ranAt).toHaveLength(3))
    counting = false
    expect(ranAt.map(([name]) => name)).toEqual(['a', 'b', 'c'])
    const turns = ranAt.map(([, at]) => at)
    expect(new Set(turns).size).toBe(3)
  })

  it('still runs every task when no window ever shows', async () => {
    const { runAfterFirstWindowShown } = await import('./first-window-deferral')
    vi.useFakeTimers()
    const ran: string[] = []
    runAfterFirstWindowShown(() => ran.push('a'), 5)
    runAfterFirstWindowShown(() => {
      throw new Error('boom')
    }, 5)
    runAfterFirstWindowShown(() => ran.push('c'), 10)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await vi.advanceTimersByTimeAsync(4)
    expect(ran).toEqual([])
    await vi.advanceTimersByTimeAsync(20)
    expect(ran).toEqual(['a', 'c'])
    warn.mockRestore()
  })
})
