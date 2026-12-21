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

it('keeps a committed phone input floor over an older Restore while preserving Desktop width', async () => {
  const runtime = new OrcaRuntimeService()
  let size = { cols: 120, rows: 40 }
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => size,
    resize: (_id, cols, rows) => {
      size = { cols, rows }
      return true
    }
  })
  runtime.registerPty('pty-1', 'wt-1')
  try {
    await runtime.handleMobileSubscribe('pty-1', 'phone', { cols: 48, rows: 24 })
    runtime.setMobileDisplayMode('pty-1', 'desktop')
    await runtime.applyMobileDisplayMode('pty-1')
    const olderRestore = runtime.reclaimTerminalForDesktop('pty-1')
    await runtime.mobileTookFloor('pty-1', 'phone')
    expect([
      await olderRestore,
      runtime.getDriver('pty-1'),
      runtime.getMobileDisplayMode('pty-1'),
      size
    ]).toEqual([false, { kind: 'mobile', clientId: 'phone' }, 'desktop', { cols: 120, rows: 40 }])

    const retry = runtime.reclaimTerminalForDesktop('pty-1')
    runtime.beginMobileInputFloor('pty-1', 'phone')?.rollback()
    expect([await retry, runtime.getDriver('pty-1')]).toEqual([true, { kind: 'desktop' }])
  } finally {
    await runtime.onPtyExit('pty-1', 0)
  }
})
