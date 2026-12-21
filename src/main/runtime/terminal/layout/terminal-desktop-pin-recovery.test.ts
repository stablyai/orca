import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'

it('keeps a successful Desktop restore authoritative over an earlier failed restore', async () => {
  const runtime = new OrcaRuntimeService()
  let size = { cols: 120, rows: 40 }
  let failNextResize = false
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => size,
    resize: (_id, cols, rows) => {
      if (failNextResize) {
        failNextResize = false
        return false
      }
      size = { cols, rows }
      return true
    }
  })
  runtime.registerPty('pty-1', 'wt-1')
  try {
    await runtime.handleMobileSubscribe('pty-1', 'phone', { cols: 48, rows: 24 })
    runtime.setMobileDisplayMode('pty-1', 'desktop')
    failNextResize = true
    await Promise.all([
      runtime.mobileTookFloor('pty-1', 'phone'),
      runtime.mobileTookFloor('pty-1', 'phone')
    ])
    expect([runtime.getMobileDisplayMode('pty-1'), size]).toEqual([
      'desktop',
      { cols: 120, rows: 40 }
    ])
    runtime.setMobileDisplayMode('pty-1', 'auto')
    await runtime.applyMobileDisplayMode('pty-1')
    expect([runtime.getMobileDisplayMode('pty-1'), size]).toEqual(['auto', { cols: 48, rows: 24 }])
  } finally {
    await runtime.onPtyExit('pty-1', 0)
  }
})
