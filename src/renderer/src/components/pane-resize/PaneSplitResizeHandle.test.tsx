// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { ResizeHandle } from './PaneSplitResizeHandle'
import { isWebviewDragPassthroughActive } from '../browser-pane/host-guest/drag/webview-drag-passthrough'

afterEach(cleanup)

function split() {
  const ratios: number[] = []
  const { getByRole } = render(
    <div>
      <div />
      <ResizeHandle
        direction="horizontal"
        ratio={0.5}
        onResizeStart={() => {}}
        onRatioChange={(ratio) => ratios.push(ratio)}
      />
      <div />
    </div>
  )
  const handle = getByRole('separator')
  handle.parentElement!.getBoundingClientRect = () => DOMRect.fromRect({ width: 100 })
  return { handle, ratios }
}

it('commits a remote mouse drag once even when the pointer ID changes and another button is released', () => {
  const { handle, ratios } = split()
  fireEvent.pointerDown(handle, { pointerType: 'mouse', pointerId: 1, button: 0, clientX: 50 })
  fireEvent.mouseDown(handle, { button: 0, clientX: 50 })
  fireEvent.pointerMove(window, { pointerType: 'mouse', pointerId: 7, buttons: 1, clientX: 60 })
  fireEvent.mouseMove(window, { buttons: 1, clientX: 60 })
  fireEvent.mouseUp(window, { button: 2, buttons: 1, clientX: 60 })
  expect(ratios).toEqual([])
  fireEvent.mouseUp(window, { button: 0, clientX: 70 })
  expect(ratios).toEqual([0.7])
  expect(isWebviewDragPassthroughActive()).toBe(false)
})

it('keeps a pen drag through compatibility mouse events and releases it once on cancellation', () => {
  const { handle, ratios } = split()
  const pen = { pointerType: 'pen', pointerId: 3 }
  fireEvent.pointerDown(handle, { ...pen, button: 0, clientX: 50 })
  fireEvent.pointerMove(window, { ...pen, buttons: 1, clientX: 60 })
  fireEvent.mouseDown(handle, { button: 0 })
  fireEvent.mouseUp(window, { button: 0 })
  fireEvent.pointerCancel(window, { pointerType: 'touch', pointerId: 3 })
  expect(ratios).toEqual([])
  fireEvent.pointerCancel(window, pen)
  fireEvent.pointerUp(window, { ...pen, clientX: 80 })
  expect(ratios).toEqual([0.6])
  expect(isWebviewDragPassthroughActive()).toBe(false)
})
