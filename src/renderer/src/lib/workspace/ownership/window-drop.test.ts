// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  classifyWindowDropRelease,
  createWindowDropHighlightTracker,
  dropOutsideWindow,
  WINDOW_DROP_DETACH_MARGIN_PX
} from './window-drop'
import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type {
  WindowDropHighlightItem,
  WindowDropHighlightRequest
} from '../../../../../shared/window-ownership/window-ownership-contracts'

function makePointerEvent(args: {
  clientX: number
  clientY: number
  screenX?: number
  screenY?: number
  pointerType?: string
}): PointerEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dropOutsideWindow reads only pointerType and client/screen coordinates
  return {
    pointerType: args.pointerType ?? 'mouse',
    clientX: args.clientX,
    clientY: args.clientY,
    screenX: args.screenX ?? args.clientX,
    screenY: args.screenY ?? args.clientY
  } as unknown as PointerEvent
}

describe('classifyWindowDropRelease', () => {
  const viewportWidth = 1000
  const viewportHeight = 800

  it('returns local for coordinates inside the client viewport', () => {
    expect(
      classifyWindowDropRelease({ clientX: 0, clientY: 0, viewportWidth, viewportHeight })
    ).toBe('local')
    expect(
      classifyWindowDropRelease({ clientX: 999, clientY: 799, viewportWidth, viewportHeight })
    ).toBe('local')
  })

  it('returns cancel for near-miss edge overshoots inside the outside margin', () => {
    const insideMargin = WINDOW_DROP_DETACH_MARGIN_PX - 1
    expect(
      classifyWindowDropRelease({ clientX: -1, clientY: 400, viewportWidth, viewportHeight })
    ).toBe('cancel')
    expect(
      classifyWindowDropRelease({
        clientX: -insideMargin,
        clientY: 400,
        viewportWidth,
        viewportHeight
      })
    ).toBe('cancel')
    expect(
      classifyWindowDropRelease({
        clientX: viewportWidth,
        clientY: 400,
        viewportWidth,
        viewportHeight
      })
    ).toBe('cancel')
    expect(
      classifyWindowDropRelease({
        clientX: viewportWidth + insideMargin,
        clientY: 400,
        viewportWidth,
        viewportHeight
      })
    ).toBe('cancel')
    expect(
      classifyWindowDropRelease({
        clientX: 400,
        clientY: -insideMargin,
        viewportWidth,
        viewportHeight
      })
    ).toBe('cancel')
    expect(
      classifyWindowDropRelease({
        clientX: 400,
        clientY: viewportHeight + insideMargin,
        viewportWidth,
        viewportHeight
      })
    ).toBe('cancel')
    expect(
      classifyWindowDropRelease({
        clientX: -insideMargin,
        clientY: -insideMargin,
        viewportWidth,
        viewportHeight
      })
    ).toBe('cancel')
  })

  it('returns transfer once the release reaches or passes the detach margin on any edge', () => {
    const margin = WINDOW_DROP_DETACH_MARGIN_PX
    expect(
      classifyWindowDropRelease({ clientX: -margin, clientY: 400, viewportWidth, viewportHeight })
    ).toBe('transfer')
    expect(
      classifyWindowDropRelease({
        clientX: viewportWidth + margin,
        clientY: 400,
        viewportWidth,
        viewportHeight
      })
    ).toBe('transfer')
    expect(
      classifyWindowDropRelease({ clientX: 400, clientY: -margin, viewportWidth, viewportHeight })
    ).toBe('transfer')
    expect(
      classifyWindowDropRelease({
        clientX: 400,
        clientY: viewportHeight + margin,
        viewportWidth,
        viewportHeight
      })
    ).toBe('transfer')
  })
})

describe('dropOutsideWindow', () => {
  const originalApi = window.api
  const originalInnerWidth = window.innerWidth
  const originalInnerHeight = window.innerHeight

  afterEach(() => {
    window.api = originalApi
    Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: originalInnerHeight, configurable: true })
  })

  function installViewportAndDropTarget(
    dropTarget: (x: number, y: number) => Promise<string | null>
  ) {
    Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dropOutsideWindow only reads window.api.ownership.dropTarget
    window.api = { ownership: { dropTarget } } as unknown as typeof window.api
  }

  it('stops waiting after one deadline, and then starts no move', async () => {
    vi.useFakeTimers()
    try {
      const lookup = Promise.withResolvers<null>()
      const move = vi.fn(async () => true)
      const settled = vi.fn()
      installViewportAndDropTarget(() => lookup.promise)
      const drop = dropOutsideWindow(makePointerEvent({ clientX: -120, clientY: 300 }), move)
      void (drop && drop.settled.then(settled))
      await vi.advanceTimersByTimeAsync(11_000)
      expect(settled).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(settled).toHaveBeenCalled()
      lookup.resolve(null)
      await vi.advanceTimersByTimeAsync(0)
      expect(move).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not detach on an inside release (including re-entry before release) or touch input', () => {
    const dropTarget = vi.fn(async () => null)
    const move = vi.fn()
    installViewportAndDropTarget(dropTarget)

    expect(dropOutsideWindow(makePointerEvent({ clientX: 500, clientY: 300 }), move)).toBe(false)
    expect(
      dropOutsideWindow(
        makePointerEvent({ clientX: -120, clientY: 300, pointerType: 'touch' }),
        move
      )
    ).toBe(false)
    expect(dropTarget).not.toHaveBeenCalled()
    expect(move).not.toHaveBeenCalled()
  })

  it('cancels near-miss edge overshoots over empty desktop after hit-testing', async () => {
    const dropTarget = vi.fn(async () => null)
    const move = vi.fn()
    installViewportAndDropTarget(dropTarget)

    expect(
      dropOutsideWindow(
        makePointerEvent({ clientX: -1, clientY: 300, screenX: -1, screenY: 300 }),
        move
      )
    ).not.toBe(false)
    expect(
      dropOutsideWindow(
        makePointerEvent({
          clientX: 1000 + WINDOW_DROP_DETACH_MARGIN_PX - 1,
          clientY: 300,
          screenX: 1000 + WINDOW_DROP_DETACH_MARGIN_PX - 1,
          screenY: 300
        }),
        move
      )
    ).not.toBe(false)
    await Promise.resolve()
    await Promise.resolve()

    expect(dropTarget).toHaveBeenCalledTimes(2)
    expect(move).not.toHaveBeenCalled()
  })

  it('transfers a release within the 12 px edge margin when hit-testing lands on another Orca window', async () => {
    const dropTarget = vi.fn(async () => 'win-b')
    const move = vi.fn(async () => ({ ok: true as const, windowKey: 'win-b' }))
    installViewportAndDropTarget(dropTarget)

    // Adjacent maximized window on monitor B starts immediately at clientX = 1000.
    const consumed = dropOutsideWindow(
      makePointerEvent({
        clientX: 1008,
        clientY: 300,
        screenX: 1008,
        screenY: 300
      }),
      move
    )
    expect(consumed).not.toBe(false)
    await Promise.resolve()
    await Promise.resolve()

    expect(dropTarget).toHaveBeenCalledWith(1008, 300)
    expect(move).toHaveBeenCalledWith('win-b', { x: 1008, y: 300 }, expect.any(AbortSignal))
  })

  it('cancels a release within the 12 px edge margin when hit-testing returns the current window or coordinates are non-finite', async () => {
    const dropTarget = vi.fn(async () => MAIN_WINDOW_KEY)
    const move = vi.fn()
    installViewportAndDropTarget(dropTarget)

    expect(
      dropOutsideWindow(
        makePointerEvent({ clientX: 1008, clientY: 300, screenX: 1008, screenY: 300 }),
        move
      )
    ).not.toBe(false)
    expect(
      dropOutsideWindow(
        makePointerEvent({ clientX: Number.NaN, clientY: 300, screenX: 1008, screenY: 300 }),
        move
      )
    ).not.toBe(false)
    await Promise.resolve()
    await Promise.resolve()

    expect(dropTarget).toHaveBeenCalledTimes(1)
    expect(move).not.toHaveBeenCalled()
  })

  it('resolves the drop target and transfers when released past the detach margin', async () => {
    const dropTarget = vi.fn(async () => null)
    const move = vi.fn(async () => ({ ok: true as const, windowKey: 'win-new' }))
    installViewportAndDropTarget(dropTarget)

    const consumed = dropOutsideWindow(
      makePointerEvent({
        clientX: 1000 + WINDOW_DROP_DETACH_MARGIN_PX,
        clientY: 250,
        screenX: 1400,
        screenY: 320
      }),
      move
    )
    expect(consumed).not.toBe(false)
    await Promise.resolve()
    await Promise.resolve()

    expect(dropTarget).toHaveBeenCalledWith(1400, 320)
    expect(move).toHaveBeenCalledWith(null, { x: 1400, y: 320 }, expect.any(AbortSignal))
  })

  it('skips move when main reports the drop landed back on the current window', async () => {
    const dropTarget = vi.fn(async () => MAIN_WINDOW_KEY)
    const move = vi.fn()
    installViewportAndDropTarget(dropTarget)

    const consumed = dropOutsideWindow(
      makePointerEvent({
        clientX: -WINDOW_DROP_DETACH_MARGIN_PX - 20,
        clientY: 200,
        screenX: 10,
        screenY: 200
      }),
      move
    )
    expect(consumed).not.toBe(false)
    await Promise.resolve()
    await Promise.resolve()

    expect(dropTarget).toHaveBeenCalledWith(10, 200)
    expect(move).not.toHaveBeenCalled()
  })
})

describe('createWindowDropHighlightTracker', () => {
  const originalApi = window.api
  const originalInnerWidth = window.innerWidth
  const originalInnerHeight = window.innerHeight
  const originalRaf = window.requestAnimationFrame
  const originalCancelRaf = window.cancelAnimationFrame
  const items: readonly WindowDropHighlightItem[] = [
    { claim: { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo-a::/a' } }
  ]

  afterEach(() => {
    window.api = originalApi
    Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: originalInnerHeight, configurable: true })
    window.requestAnimationFrame = originalRaf
    window.cancelAnimationFrame = originalCancelRaf
  })

  it('throttles outside updates per frame, matches the 12 px margin rule, and clears on re-entry or cancel', () => {
    Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    const sent: (WindowDropHighlightRequest | null)[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tracker only reads window.api.ownership.updateDropHighlight
    window.api = {
      ownership: { updateDropHighlight: (req: WindowDropHighlightRequest | null) => sent.push(req) }
    } as unknown as typeof window.api

    let nextId = 1
    const frames = new Map<number, FrameRequestCallback>()
    window.requestAnimationFrame = (cb) => {
      const id = nextId++
      frames.set(id, cb)
      return id
    }
    window.cancelAnimationFrame = (id) => frames.delete(id)
    const flush = () => {
      const pending = [...frames.values()]
      frames.clear()
      for (const cb of pending) {
        cb(16)
      }
    }

    const tracker = createWindowDropHighlightTracker()
    const deps = ['sel-1']
    let buildCalls = 0
    const source = {
      deps,
      build: () => {
        buildCalls += 1
        return { items }
      }
    }

    // Inside viewport and touch send nothing.
    tracker.update(makePointerEvent({ clientX: 500, clientY: 300 }), source)
    tracker.update(makePointerEvent({ clientX: -120, clientY: 300, pointerType: 'touch' }), source)
    expect(frames.size).toBe(0)
    expect(sent).toEqual([])

    // Multiple outside moves in one frame coalesce to one IPC; stationary move skips resend.
    tracker.update(makePointerEvent({ clientX: 1008, clientY: 300 }), source)
    tracker.update(
      makePointerEvent({
        clientX: 1000 + WINDOW_DROP_DETACH_MARGIN_PX + 20,
        clientY: 320,
        screenX: 1400,
        screenY: 320
      }),
      source
    )
    expect(frames.size).toBe(1)
    flush()
    tracker.update(
      makePointerEvent({
        clientX: 1000 + WINDOW_DROP_DETACH_MARGIN_PX + 20,
        clientY: 320,
        screenX: 1400,
        screenY: 320
      }),
      source
    )
    flush()
    expect(sent).toEqual([{ x: 1400, y: 320, detaches: true, items }])

    // Distinct moves reuse the built payload with coordinate-only updates; dep change rebuilds at same point.
    tracker.update(
      makePointerEvent({ clientX: 1060, clientY: 320, screenX: 1410, screenY: 320 }),
      source
    )
    flush()
    tracker.update(
      makePointerEvent({ clientX: 1070, clientY: 320, screenX: 1420, screenY: 320 }),
      source
    )
    flush()
    expect(buildCalls).toBe(1)
    expect(sent).toEqual([
      { x: 1400, y: 320, detaches: true, items },
      { x: 1410, y: 320, detaches: true },
      { x: 1420, y: 320, detaches: true }
    ])

    tracker.update(makePointerEvent({ clientX: 1070, clientY: 320, screenX: 1420, screenY: 320 }), {
      ...source,
      deps: ['sel-2']
    })
    flush()
    expect(buildCalls).toBe(2)
    expect(sent.at(-1)).toEqual({ x: 1420, y: 320, detaches: true, items })

    // Re-entering source viewport clears immediately without redundant clears.
    sent.length = 0
    tracker.update(makePointerEvent({ clientX: 999, clientY: 320 }), source)
    tracker.update(makePointerEvent({ clientX: 900, clientY: 320 }), source)
    expect(sent).toEqual([null])

    // Inside the 12 px edge margin still queries main for adjacent windows; clear cancels pending frame.
    tracker.update(makePointerEvent({ clientX: 1008, clientY: 300 }), source)
    flush()
    tracker.update(makePointerEvent({ clientX: 1100, clientY: 300 }), source)
    tracker.clear()
    flush()
    tracker.clear()
    expect(sent).toEqual([null, { x: 1008, y: 300, detaches: false, items }, null])

    // With nothing to move main is told once, so it can refuse; it is asked again when deps change.
    sent.length = 0
    let searches = 0
    const empty = { deps: ['empty'], build: () => (searches++, null) }
    for (const clientX of [1100, 1110, 1120]) {
      tracker.update(makePointerEvent({ clientX, clientY: 300 }), empty)
      flush()
    }
    tracker.update(makePointerEvent({ clientX: 1120, clientY: 300 }), source)
    flush()
    expect(searches).toBe(1)
    expect(sent[0]).toEqual({ x: 1100, y: 300, detaches: true, items: [] })
    expect(sent.at(-1)).toEqual({ x: 1120, y: 300, detaches: true, items })
  })
})
