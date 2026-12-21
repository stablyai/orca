import { expect, it } from 'vitest'
import { PTY_A, setupMainOwnedWorkspace } from './main-owned-workspace-runtime-fixture'

it.each(['subscriber', 'renderer', 'no subscriber', 'remote viewer'])(
  'keeps a refused Restore retryable with %s',
  async (scope) => {
    const { runtime } = await setupMainOwnedWorkspace()
    let size = { cols: 120, rows: 40 }
    let refused = false
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      getSize: () => size,
      resize: (_, cols, rows) => {
        if (refused) {
          return false
        }
        size = { cols, rows }
        return true
      }
    })
    try {
      await runtime.handleMobileSubscribe(PTY_A, 'phone', { cols: 48, rows: 24 })
      runtime.setMobileDisplayMode(PTY_A, 'auto')
      await runtime.applyMobileDisplayMode(PTY_A)
      if (scope === 'remote viewer') {
        await runtime.updateRemoteDesktopViewer(PTY_A, 'desk', 'dashboard-preview:desk', 118, 35)
      }
      if (scope === 'renderer') {
        runtime.recordRendererGeometry(PTY_A, 120, 40)
      }
      runtime.setMobileDisplayMode(PTY_A, 'desktop')
      refused = true
      await runtime.applyMobileDisplayMode(PTY_A)
      if (scope === 'no subscriber' || scope === 'remote viewer') {
        runtime.handleMobileUnsubscribe(PTY_A, 'phone')
      }
      expect([
        await runtime.reclaimTerminalForDesktop(PTY_A),
        runtime.getDriver(PTY_A),
        runtime.getTerminalFitOverride(PTY_A)?.cols,
        size
      ]).toEqual([false, { kind: 'desktop' }, 48, { cols: 48, rows: 24 }])
      refused = false
      expect(await runtime.reclaimTerminalForDesktop(PTY_A)).toBe(true)
      expect([runtime.getTerminalFitOverride(PTY_A), size]).toEqual([
        null,
        scope === 'remote viewer' ? { cols: 118, rows: 35 } : { cols: 120, rows: 40 }
      ])
    } finally {
      runtime.intentionalPtyStops.mark(PTY_A, 'reversible', null)
      await runtime.onPtyExit(PTY_A, 0)
    }
  }
)
