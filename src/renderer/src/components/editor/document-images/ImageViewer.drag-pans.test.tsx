// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import ImageViewer from './ImageViewer'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

// The pane's canvas reports the size the fit is computed against; without it no geometry exists.
function stubCanvasSize(width: number, height: number): void {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(height)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(): void {
        this.callback([], this as unknown as ResizeObserver)
      }
      unobserve(): void {}
      disconnect(): void {}
    }
  )
}

const WIDE_IMAGE = { width: 3100, height: 723 }

function renderPaneImage(): HTMLElement {
  const { getByTestId } = render(
    <ImageViewer filePath="wide.png" mimeType="image/png" content="iVBORw0KGgo=" />
  )
  const image = document.querySelector('img')
  if (!image) {
    throw new Error('the pane never rendered its image')
  }
  Object.defineProperty(image, 'naturalWidth', { value: WIDE_IMAGE.width })
  Object.defineProperty(image, 'naturalHeight', { value: WIDE_IMAGE.height })
  fireEvent.load(image)
  return getByTestId('pan-zoom-image-canvas')
}

function drag(canvas: HTMLElement): void {
  fireEvent.pointerDown(canvas, {
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
    clientX: 200,
    clientY: 120
  })
  fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: 'mouse', clientX: 150, clientY: 120 })
  fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: 'mouse', clientX: 100, clientY: 120 })
  fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: 'mouse', clientX: 100, clientY: 120 })
}

function imageLeft(canvas: HTMLElement): string | undefined {
  const image = canvas.querySelector('img') as HTMLElement | null
  return image?.style.transform.match(/translate\((-?[\d.]+)px/)?.[1]
}

it('pans a zoomed image with a plain left drag, like the popup viewer', () => {
  stubCanvasSize(600, 400)
  const canvas = renderPaneImage()

  // A click alone still toggles fit and actual size.
  act(() => {
    fireEvent.pointerDown(canvas, { button: 0, pointerId: 2, pointerType: 'mouse', clientX: 300, clientY: 200 })
    fireEvent.pointerUp(canvas, { button: 0, pointerId: 2, pointerType: 'mouse', clientX: 300, clientY: 200 })
  })
  const zoomedLeft = imageLeft(canvas)

  act(() => drag(canvas))
  const draggedLeft = imageLeft(canvas)

  expect(draggedLeft).toBeDefined()
  expect(Number(draggedLeft)).toBeLessThan(Number(zoomedLeft))
})
