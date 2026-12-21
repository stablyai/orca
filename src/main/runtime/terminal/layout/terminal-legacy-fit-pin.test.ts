import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'

it.each(['mobile', 'desktop'])(
  'honors a legacy phone fit over a Desktop pin with a %s floor',
  async (floor) => {
    const runtime = new OrcaRuntimeService()
    let size = { cols: 120, rows: 40 }
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      getSize: () => size,
      resize: (_, cols, rows) => {
        size = { cols, rows }
        return true
      }
    })
    runtime.registerPty('pty-1', 'wt-1')
    try {
      await runtime.handleMobileSubscribe('pty-1', 'phone', { cols: 48, rows: 24 })
      runtime.setMobileDisplayMode('pty-1', 'desktop')
      await runtime.applyMobileDisplayMode('pty-1')
      if (floor === 'desktop') {
        await runtime.reclaimTerminalForDesktop('pty-1')
      }
      const reply = await runtime.resizeForClient('pty-1', 'mobile-fit', 'phone', 60, 26)
      expect([
        reply.mode,
        reply.cols,
        reply.rows,
        runtime.getMobileDisplayMode('pty-1'),
        size
      ]).toEqual(['mobile-fit', 60, 26, 'auto', { cols: 60, rows: 26 }])
      await runtime.resizeForClient('pty-1', 'restore', 'phone')
      expect(size).toEqual({ cols: 120, rows: 40 })
    } finally {
      await runtime.onPtyExit('pty-1', 0)
    }
  }
)
