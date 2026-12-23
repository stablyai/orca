// Perf contract for STA-32674 (introduced by #77479): every row wrapped in FoldRow attached an
// onLayout listener and called setNatural(height) on first layout even when phase === 'shown'
// (idle), causing N extra React state updates and re-renders while scrolling past N unfolded rows.
// Reverting the fix fails the idle onLayout attachment and commit counts below.
import { createElement, Profiler, type ReactElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', async () => {
  const { createElement } = await import('react')
  return {
    StyleSheet: { create: (styles: unknown) => styles },
    View: (props: Record<string, unknown>) => createElement('View', props)
  }
})

vi.mock('../motion/css-transition', async () => {
  const { createElement } = await import('react')
  return {
    MotionView: (props: Record<string, unknown>) => createElement('MotionView', props),
    cssTransition: (properties: readonly string[], ms: number) => ({
      transitionProperty: [...properties],
      transitionDuration: ms
    })
  }
})

import { FoldRow, type FoldPhase } from './section-fold'

let renderer: ReactTestRenderer | undefined

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function stubAnimationFrames() {
  let nextId = 1
  const pending = new Map<number, FrameRequestCallback>()
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = nextId++
    pending.set(id, cb)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    pending.delete(id)
  })
  return {
    count: () => pending.size,
    flushNext: (timestamp: number) => {
      const next = pending.entries().next()
      if (next.done) {
        throw new Error('no queued animation frame')
      }
      const [id, cb] = next.value
      pending.delete(id)
      cb(timestamp)
    }
  }
}

function flattenedStyle(style: unknown): Record<string, unknown> {
  if (!style) {
    return {}
  }
  if (Array.isArray(style)) {
    return Object.assign({}, ...style.map(flattenedStyle))
  }
  return typeof style === 'object' ? Object.fromEntries(Object.entries(style)) : {}
}

function innerViews(root: ReactTestInstance): ReactTestInstance[] {
  return root.findAll((node) => String(node.type) === 'View')
}

function motionView(root: ReactTestInstance): ReactTestInstance {
  return root.find((node) => String(node.type) === 'MotionView')
}

function renderFoldRow(phase: FoldPhase, reduced = false): ReactElement {
  return (
    <FoldRow phase={phase} reduced={reduced}>
      {createElement('RowContent', null)}
    </FoldRow>
  )
}

describe('FoldRow idle scroll perf contract', () => {
  it('attaches 0 onLayout handlers and triggers 0 post-mount commits across 200 idle rows', () => {
    let updateCommits = 0
    const onRender = (_id: string, phase: 'mount' | 'update' | 'nested-update') => {
      if (phase !== 'mount') {
        updateCommits += 1
      }
    }

    const measureCalls = vi.fn()
    const tree = createElement(
      'List',
      null,
      Array.from({ length: 200 }, (_, index) => (
        <Profiler key={`row-${index}`} id={`idle-${index}`} onRender={onRender}>
          {renderFoldRow('shown', false)}
        </Profiler>
      ))
    )

    act(() => {
      renderer = create(tree, {
        createNodeMock: (element) =>
          element.type === 'View'
            ? {
                measure: (cb: (x: number, y: number, w: number, h: number) => void) => {
                  measureCalls()
                  cb(0, 0, 320, 68)
                }
              }
            : null
      })
    })

    const views = innerViews(renderer!.root)
    expect(views.length).toBe(200)
    const withOnLayout = views.filter((node) => typeof node.props.onLayout === 'function')

    // Simulate React Native dispatching layout on every view that subscribed to onLayout.
    act(() => {
      for (const view of withOnLayout) {
        view.props.onLayout({ nativeEvent: { layout: { width: 320, height: 68 } } })
      }
    })

    expect(withOnLayout.length).toBe(0)
    expect(measureCalls).toHaveBeenCalledTimes(0)
    expect(updateCommits).toBe(0)
  })

  it('measures on demand when folding an idle row, animates shut, and re-measures fresh after settling', () => {
    vi.useFakeTimers()
    const frames = stubAnimationFrames()

    let measuredHeight = 68
    let pendingMeasure: ((x: number, y: number, w: number, h: number) => void) | null = null
    const measureSpy = vi.fn((cb: (x: number, y: number, w: number, h: number) => void) => {
      pendingMeasure = cb
    })

    act(() => {
      renderer = create(renderFoldRow('shown'), {
        createNodeMock: (element) => (element.type === 'View' ? { measure: measureSpy } : null)
      })
    })

    expect(measureSpy).toHaveBeenCalledTimes(0)
    expect(innerViews(renderer!.root)[0]!.props.onLayout).toBeUndefined()
    expect(motionView(renderer!.root).props.style).toBeNull()

    // Start folding: frames without snapping height to 0 while waiting for on-demand measurement.
    act(() => {
      renderer!.update(renderFoldRow('folding'))
    })
    expect(measureSpy).toHaveBeenCalledTimes(1)
    const preMeasureStyle = flattenedStyle(motionView(renderer!.root).props.style)
    expect(preMeasureStyle.opacity).toBe(1)
    expect(preMeasureStyle.height).toBeUndefined()
    expect(frames.count()).toBe(0)

    // Measurement lands: pins starting height 68 and schedules the close frame on rAF.
    act(() => {
      pendingMeasure?.(0, 0, 320, measuredHeight)
      pendingMeasure = null
    })
    const startFoldStyle = flattenedStyle(motionView(renderer!.root).props.style)
    expect(startFoldStyle.opacity).toBe(1)
    expect(startFoldStyle.height).toBe(68)
    expect(startFoldStyle.transitionProperty).toEqual(['height', 'opacity'])
    expect(frames.count()).toBe(1)

    // Next frame eases shut to height 0, opacity 0.
    act(() => {
      frames.flushNext(16)
    })
    expect(frames.count()).toBe(0)
    const shutStyle = flattenedStyle(motionView(renderer!.root).props.style)
    expect(shutStyle.opacity).toBe(0)
    expect(shutStyle.height).toBe(0)

    // Reopen mid-fold: eases back open to 68, then settles back to unframed idle state.
    act(() => {
      renderer!.update(renderFoldRow('unfolding'))
    })
    expect(frames.count()).toBe(1)
    act(() => {
      frames.flushNext(32)
    })
    expect(frames.count()).toBe(0)
    const reopenedStyle = flattenedStyle(motionView(renderer!.root).props.style)
    expect(reopenedStyle.opacity).toBe(1)
    expect(reopenedStyle.height).toBe(68)

    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(motionView(renderer!.root).props.style).toBeNull()
    expect(innerViews(renderer!.root)[0]!.props.onLayout).toBeUndefined()

    // A later fold re-measures fresh height (e.g. content grew to 92 while idle).
    measuredHeight = 92
    act(() => {
      renderer!.update(renderFoldRow('shown'))
    })
    act(() => {
      renderer!.update(renderFoldRow('folding'))
    })
    expect(measureSpy).toHaveBeenCalledTimes(2)
    act(() => {
      pendingMeasure?.(0, 0, 320, measuredHeight)
      pendingMeasure = null
    })
    expect(flattenedStyle(motionView(renderer!.root).props.style).height).toBe(92)
    // Reopening before the queued rAF fires cancels the shut frame cleanly.
    expect(frames.count()).toBe(1)
    act(() => {
      renderer!.update(renderFoldRow('unfolding'))
    })
    expect(frames.count()).toBe(0)
  })

  it('cancels pending measurement and settles cleanly if reopened before measure resolves', () => {
    vi.useFakeTimers()
    const frames = stubAnimationFrames()

    let pendingMeasure: ((x: number, y: number, w: number, h: number) => void) | null = null
    const measureSpy = vi.fn((cb: (x: number, y: number, w: number, h: number) => void) => {
      pendingMeasure = cb
    })

    act(() => {
      renderer = create(renderFoldRow('shown'), {
        createNodeMock: (element) => (element.type === 'View' ? { measure: measureSpy } : null)
      })
    })
    act(() => {
      renderer!.update(renderFoldRow('folding'))
    })
    expect(measureSpy).toHaveBeenCalledTimes(1)
    // Reopened before measure() resolves: cancels the in-flight measurement and starts settle timer.
    act(() => {
      renderer!.update(renderFoldRow('unfolding'))
    })
    // A late measure() callback must be dropped: no pinned height/minHeight and no timer reset.
    act(() => {
      vi.advanceTimersByTime(150)
      pendingMeasure?.(0, 0, 320, 68)
      pendingMeasure = null
    })
    expect(flattenedStyle(motionView(renderer!.root).props.style).height).toBeUndefined()
    expect(flattenedStyle(innerViews(renderer!.root)[0]!.props.style).minHeight).toBeUndefined()
    expect(frames.count()).toBe(0)

    // Remaining 150 ms finishes the original 300 ms settle without having been restarted.
    act(() => {
      vi.advanceTimersByTime(150)
    })
    expect(motionView(renderer!.root).props.style).toBeNull()
    expect(innerViews(renderer!.root)[0]!.props.onLayout).toBeUndefined()
  })

  it('unfolds newly mounted rows via onLayout without calling measure, and skips measurement under reduced motion', () => {
    vi.useFakeTimers()
    const frames = stubAnimationFrames()
    const unfoldMeasureSpy = vi.fn()

    act(() => {
      renderer = create(renderFoldRow('unfolding', false), {
        createNodeMock: (element) =>
          element.type === 'View' ? { measure: unfoldMeasureSpy } : null
      })
    })

    const view = innerViews(renderer!.root)[0]!
    expect(unfoldMeasureSpy).toHaveBeenCalledTimes(0)
    expect(typeof view.props.onLayout).toBe('function')
    expect(flattenedStyle(motionView(renderer!.root).props.style)).toMatchObject({
      opacity: 0,
      height: 0
    })
    expect(flattenedStyle(view.props.style).position).toBe('absolute')

    act(() => {
      view.props.onLayout({ nativeEvent: { layout: { width: 320, height: 74 } } })
    })
    expect(frames.count()).toBe(1)
    act(() => {
      frames.flushNext(16)
    })
    expect(frames.count()).toBe(0)
    expect(flattenedStyle(motionView(renderer!.root).props.style)).toMatchObject({
      opacity: 1,
      height: 74
    })

    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(motionView(renderer!.root).props.style).toBeNull()
    expect(innerViews(renderer!.root)[0]!.props.onLayout).toBeUndefined()

    // Reduced motion fades opacity without attaching onLayout or calling measure() on fold or unfold.
    act(() => renderer?.unmount())
    const reducedMeasureSpy = vi.fn()
    act(() => {
      renderer = create(renderFoldRow('unfolding', true), {
        createNodeMock: (element) =>
          element.type === 'View' ? { measure: reducedMeasureSpy } : null
      })
    })
    expect(reducedMeasureSpy).toHaveBeenCalledTimes(0)
    expect(innerViews(renderer!.root)[0]!.props.onLayout).toBeUndefined()
    expect(flattenedStyle(motionView(renderer!.root).props.style).opacity).toBe(0)
    expect(flattenedStyle(motionView(renderer!.root).props.style).height).toBeUndefined()
    expect(frames.count()).toBe(1)
    act(() => {
      frames.flushNext(32)
    })
    expect(frames.count()).toBe(0)
    expect(flattenedStyle(motionView(renderer!.root).props.style).opacity).toBe(1)
    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(motionView(renderer!.root).props.style).toBeNull()

    act(() => {
      renderer!.update(renderFoldRow('folding', true))
    })
    expect(reducedMeasureSpy).toHaveBeenCalledTimes(0)
    expect(innerViews(renderer!.root)[0]!.props.onLayout).toBeUndefined()
    expect(flattenedStyle(motionView(renderer!.root).props.style).opacity).toBe(1)
    expect(frames.count()).toBe(1)
    act(() => {
      frames.flushNext(48)
    })
    expect(frames.count()).toBe(0)
    expect(flattenedStyle(motionView(renderer!.root).props.style).opacity).toBe(0)
  })
})
