// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import {
  registerLivePaneManager,
  unregisterLivePaneManager
} from '@/lib/pane-manager/pane-manager-registry'
import { evidence, snapshotManualRenderDesync } from './terminal-render-desync-snapshot'
import { setTerminalRenderDesyncSentinelArmed } from './terminal-render-desync-trigger'

it('preserves the live frame when a cold capture exhausts its sentinel import', async () => {
  let frame = 'broken'
  const renderer = {
    _canvas: { toDataURL: () => frame },
    _charAtlas: { pages: [] },
    _themeService: { colors: { background: { rgba: 1 } } },
    dimensions: { device: { cell: { width: 10, height: 10 } } }
  }
  const terminal = {
    rows: 1,
    cols: 1,
    element: document.createElement('div'),
    _core: { _renderService: { _renderer: { value: renderer } } }
  }
  const manager = {
    getPanes: () => [{ id: 1, terminal }],
    resetWebglTextureAtlases() {},
    snapshotManualRenderDesync
  }
  vi.doMock('./terminal-render-desync-sentinel', () => {
    throw new TypeError('Failed to fetch dynamically imported module')
  })
  vi.spyOn(window.location, 'reload').mockImplementation(() => {
    frame = 'reloaded'
    throw new Error('document unloaded')
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  registerLivePaneManager(manager)
  document.body.append(terminal.element)
  try {
    setTerminalRenderDesyncSentinelArmed(true)
    terminal.element.dispatchEvent(
      new MouseEvent('mouseup', {
        bubbles: true,
        ctrlKey: true,
        metaKey: true,
        shiftKey: true
      })
    )
    expect(evidence[0]?.livePngDataUrl).toBe('broken')
    await vi.waitFor(() => expect(evidence).toHaveLength(0), { timeout: 3000 })
    expect(frame).toBe('broken')
  } finally {
    setTerminalRenderDesyncSentinelArmed(false)
    unregisterLivePaneManager(manager)
    terminal.element.remove()
    vi.doUnmock('./terminal-render-desync-sentinel')
    vi.restoreAllMocks()
  }
})
