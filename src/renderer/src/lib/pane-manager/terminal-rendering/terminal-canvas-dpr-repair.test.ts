// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, expect, it, vi } from 'vitest'
import type { ManagedPane } from '../pane-manager-types'
import { restoreReleasedPaneWebglCanvas } from './terminal-canvas-dpr-repair'

afterEach(() => vi.restoreAllMocks())

function restoredCanvasSize(
  devicePixelRatio: number,
  grid: { width: number; height: number },
  measured: { width: number; height: number } | null
): number[] {
  vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(devicePixelRatio)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 0
  const renderer = {
    _canvas: canvas,
    _devicePixelRatio: devicePixelRatio,
    dimensions: { device: { canvas: grid } },
    // Like xterm's WebglRenderer, which sizes the backing to the cell grid.
    handleResize: () => Object.assign(canvas, grid)
  }
  const terminal = new Terminal({ cols: 101, rows: 31 })
  Object.assign(terminal, { _core: { _renderService: { _renderer: { value: renderer } } } })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restore only reads the terminal and its container.
  const pane = { id: 1, container: document.body, terminal } as unknown as ManagedPane
  restoreReleasedPaneWebglCanvas(pane, measured)
  return [canvas.width, canvas.height]
}

it('restores a released canvas at the measured box unless the grid changed while hidden', () => {
  const grid = { width: 1111, height: 713 }
  expect(restoredCanvasSize(1.5, grid, { width: 1112, height: 713 })).toEqual([1112, 713])
  expect(restoredCanvasSize(1.5, grid, { width: 1332, height: 713 })).toEqual([1111, 713])
  expect(restoredCanvasSize(1.5, grid, null)).toEqual([1111, 713])
  // At 350%, CSS rounding alone moves the box 2 device pixels off the grid.
  expect(restoredCanvasSize(3.5, { width: 702, height: 621 }, { width: 704, height: 619 })).toEqual(
    [704, 619]
  )
})
