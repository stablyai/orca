import type React from 'react'
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { PanZoomPoint } from '../../../../../src/shared/document-preview/pan-zoom-view'
import { useMobilePanZoom, type MobilePanZoom } from './use-mobile-pan-zoom'

vi.mock('../../../navigation/use-back-claim', () => ({ useBackClaim: () => {} }))

const viewport = { width: 393, height: 852 }
const content = { width: 1000, height: 3000 }
const insets = { top: 119, right: 0, bottom: 34, left: 0 }

let renderer: ReactTestRenderer | null = null
let panZoom: MobilePanZoom | null = null
let clock = 0

afterEach(() => {
  act(() => renderer?.unmount())
  vi.unstubAllGlobals()
  renderer = null
  panZoom = null
})

function Probe(): null {
  panZoom = useMobilePanZoom(content, false, null, insets)
  return null
}

function mount(): void {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly onResize: () => void) {}
      observe(): void {
        this.onResize()
      }
      disconnect(): void {}
    }
  )
  act(() => {
    renderer = create(createElement(Probe))
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only clientWidth and clientHeight of the canvas.
  const canvas = { clientWidth: viewport.width, clientHeight: viewport.height } as HTMLDivElement
  act(() => panZoom?.setCanvas(canvas))
}

function pointer(type: string, at: PanZoomPoint): React.PointerEvent<HTMLDivElement> {
  clock += 50
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these fields of a pointer event.
  return {
    type,
    pointerId: 1,
    clientX: at.x,
    clientY: at.y,
    timeStamp: clock,
    currentTarget: {
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      setPointerCapture: () => {}
    }
  } as unknown as React.PointerEvent<HTMLDivElement>
}

function contentPointAt(at: PanZoomPoint): PanZoomPoint {
  const { offset, scale } = panZoom!
  return { x: (at.x - offset!.x) / scale, y: (at.y - offset!.y) / scale }
}

it('double-tap after a drag at fit zooms around the content under the finger', () => {
  mount()
  const drag = (from: PanZoomPoint, to: PanZoomPoint): void => {
    act(() => panZoom!.handlers.onPointerDown?.(pointer('pointerdown', from)))
    act(() => panZoom!.handlers.onPointerMove?.(pointer('pointermove', to)))
    act(() => panZoom!.handlers.onPointerUp?.(pointer('pointerup', to)))
  }
  const fittedTop = panZoom!.offset!.y
  drag({ x: 196, y: 400 }, { x: 196, y: 600 })
  expect(panZoom!.offset!.y).toBeGreaterThan(fittedTop)

  const tapAt = { x: 196, y: 300 }
  const before = contentPointAt(tapAt)
  drag(tapAt, tapAt)
  drag(tapAt, tapAt)

  expect(panZoom!.scale).toBeGreaterThan(viewport.height / content.height)
  expect(contentPointAt(tapAt).x).toBeCloseTo(before.x)
  expect(contentPointAt(tapAt).y).toBeCloseTo(before.y)
})
