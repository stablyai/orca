// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import {
  registerLivePaneManager,
  unregisterLivePaneManager
} from '@/lib/pane-manager/pane-manager-registry'
import { setTerminalRenderDesyncSentinelArmed as arm } from './terminal-render-desync-trigger'

it('persists only the still-armed snapshot when the pane closes during import', async () => {
  const saved: unknown[] = []
  vi.stubGlobal('api', {
    app: {
      writeTerminalRenderDesyncEvidence: async (entry: unknown) => {
        saved.push(entry)
        return { directory: '/evidence' }
      }
    }
  })
  let frame = 'discarded'
  const element = document.createElement('div')
  document.body.append(element)
  const renderer = {
    _canvas: { toDataURL: () => `png-${frame}` },
    _charAtlas: {},
    _themeService: { colors: { background: { rgba: 255 } } },
    dimensions: { device: { cell: { width: 2, height: 2 } } }
  }
  const line = { getCell: () => undefined, translateToString: () => frame }
  const terminal = {
    element,
    rows: 1,
    cols: 1,
    buffer: { active: { viewportY: 0, getLine: () => line } },
    _core: { _renderService: { _renderer: { value: renderer } } }
  }
  const manager = { resetWebglTextureAtlases() {}, getPanes: () => [{ id: 1, terminal }] }
  const capture = () =>
    element.dispatchEvent(
      new MouseEvent('mouseup', { bubbles: true, ctrlKey: true, metaKey: true, shiftKey: true })
    )
  registerLivePaneManager(manager)
  try {
    arm(true)
    capture()
    arm(false)
    frame = 'clicked'
    arm(true)
    capture()
    frame = 'redrawn'
    unregisterLivePaneManager(manager)
    await vi.dynamicImportSettled()
    expect(saved).toMatchObject([
      { pngDataUrl: 'png-clicked', metadata: { bufferText: 'clicked' } }
    ])
  } finally {
    arm(false)
    unregisterLivePaneManager(manager)
    element.remove()
    vi.unstubAllGlobals()
  }
})
