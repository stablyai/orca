// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { captureChunkRecoveryGuard } from '@/app-shell/startup/lazy-chunk-recovery-guards'
import { LazyChunkLoadError, loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import {
  registerLivePaneManager,
  unregisterLivePaneManager
} from '@/lib/pane-manager/pane-manager-registry'
import { evidence, snapshotManualRenderDesync } from './terminal-render-desync-snapshot'
import { setTerminalRenderDesyncSentinelArmed } from './terminal-render-desync-trigger'

it.each(['failed import', 'pending write'])(
  'preserves a cold capture across an unrelated chunk failure and a %s',
  async (stage) => {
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
    const write = Promise.withResolvers<{ directory: string }>()
    const failedChunk = (): never => {
      throw new TypeError('Failed to fetch dynamically imported module')
    }
    if (stage === 'failed import') {
      vi.doMock('./terminal-render-desync-sentinel', failedChunk)
    } else {
      vi.stubGlobal('api', { app: { writeTerminalRenderDesyncEvidence: () => write.promise } })
    }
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
      expect(captureChunkRecoveryGuard()()).toBe(false)
      if (stage === 'pending write') {
        await vi.dynamicImportSettled()
        await expect(loadChunkWithRetry(failedChunk, { retries: 0 })).rejects.toBeInstanceOf(
          LazyChunkLoadError
        )
        write.resolve({ directory: 'saved' })
        await vi.waitFor(() => expect(evidence[0]?.persistedDirectory).toBe('saved'))
      } else {
        await vi.waitFor(() => expect(evidence).toHaveLength(0), { timeout: 3000 })
      }
      expect(captureChunkRecoveryGuard()()).toBe(true)
      expect(frame).toBe('broken')
    } finally {
      setTerminalRenderDesyncSentinelArmed(false)
      unregisterLivePaneManager(manager)
      terminal.element.remove()
      evidence.length = 0
      vi.unstubAllGlobals()
      vi.doUnmock('./terminal-render-desync-sentinel')
      vi.restoreAllMocks()
    }
  }
)
