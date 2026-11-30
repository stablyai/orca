import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { isDrawnTabHeld } from '../intents/layout-owner-drawn-tab-holds'
import { preloadRendererLayoutOwner } from '../renderer-layout-owner-slot'
import { recordLayoutApply } from './layout-apply-send'

type Reply = (value: unknown) => void

describe('a drawn layout change waiting on main', () => {
  beforeAll(() => preloadRendererLayoutOwner())
  let answer: Reply | null = null

  beforeEach(() => {
    vi.useFakeTimers()
    answer = null
    vi.stubGlobal('window', {
      api: {
        runtime: {
          call: () =>
            new Promise((resolve) => {
              answer = resolve
            })
        }
      }
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  // Main can be minutes behind on queued commands; its older frames must not drop the drawn tab meanwhile.
  it('stays held until main replies, however long that takes', async () => {
    const state = { repos: [], worktreesByRepo: {}, detectedWorktreesByRepo: {} }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a local workspace needs no route state.
    recordLayoutApply(state as never, 'wt-1', {
      type: 'closeTabs',
      tabIds: ['tab-1']
    })
    expect(isDrawnTabHeld('wt-1', 'tab-1')).toBe(true)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(isDrawnTabHeld('wt-1', 'tab-1')).toBe(true)

    answer!({ id: 'layout-apply', ok: true, result: { ok: true, result: {} } })
    await vi.advanceTimersByTimeAsync(0)
    expect(isDrawnTabHeld('wt-1', 'tab-1')).toBe(false)
  })
})
