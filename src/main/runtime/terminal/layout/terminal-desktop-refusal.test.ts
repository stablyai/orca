import { expect, it } from 'vitest'
import {
  LEAF_A,
  TAB_ID,
  PTY_A,
  setupMainOwnedWorkspace
} from './main-owned-workspace-runtime-fixture'

it.each(['subscriber', 'no subscriber', 'remote viewer', 'saved grid'])(
  'keeps a refused Restore retryable with %s',
  async (scope) => {
    const { runtime, session, setSession } = await setupMainOwnedWorkspace()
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
      if (scope === 'saved grid') {
        size = { cols: 48, rows: 24 }
        const saved = session()
        setSession({
          ...saved,
          terminalLayoutsByTabId: {
            ...saved.terminalLayoutsByTabId,
            [TAB_ID]: {
              ...saved.terminalLayoutsByTabId[TAB_ID],
              lastGridsByLeafId: {
                [LEAF_A]: { cols: 48, rows: 24, desktopBeforePhone: { cols: 120, rows: 40 } }
              }
            }
          }
        })
      } else {
        await runtime.handleMobileSubscribe(PTY_A, 'phone', { cols: 48, rows: 24 })
        runtime.setMobileDisplayMode(PTY_A, 'auto')
        await runtime.applyMobileDisplayMode(PTY_A)
        if (scope === 'remote viewer') {
          await runtime.updateRemoteDesktopViewer(PTY_A, 'desk', 'dashboard-preview:desk', 118, 35)
        }
        runtime.setMobileDisplayMode(PTY_A, 'desktop')
        refused = true
        await runtime.applyMobileDisplayMode(PTY_A)
        if (scope === 'no subscriber') {
          runtime.handleMobileUnsubscribe(PTY_A, 'phone')
        }
      }
      refused = true
      const replies = () =>
        Promise.all([
          runtime.reclaimTerminalForDesktop(PTY_A),
          runtime.reclaimTerminalForDesktop(PTY_A)
        ])
      expect([
        await replies(),
        runtime.getDriver(PTY_A),
        runtime.getTerminalFitOverride(PTY_A)?.cols,
        size
      ]).toEqual([
        [false, false],
        { kind: 'desktop' },
        scope === 'saved grid' ? undefined : 48,
        { cols: 48, rows: 24 }
      ])
      const older = runtime.reclaimTerminalForDesktop(PTY_A)
      runtime.setMobileDisplayMode(PTY_A, 'auto')
      runtime.setMobileDisplayMode(PTY_A, 'desktop')
      refused = false
      expect(await Promise.all([older, runtime.reclaimTerminalForDesktop(PTY_A)])).toEqual([
        false,
        true
      ])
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

it.each(['subscribe', 'viewport'])('rolls back a refused %s phone claim', async (entry) => {
  const { runtime } = await setupMainOwnedWorkspace()
  let size = { cols: 120, rows: 40 }
  let refused = true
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
    await runtime.handleMobileSubscribe(PTY_A, 'phone')
    runtime.setMobileDisplayMode(PTY_A, 'auto')
    const fit = (cols = 48) =>
      entry === 'subscribe'
        ? runtime.handleMobileSubscribe(PTY_A, 'phone', { cols, rows: 24 })
        : runtime.updateMobileViewport(PTY_A, 'phone', { cols, rows: 24 })
    await fit()
    expect([
      runtime.getDriver(PTY_A),
      runtime.isMobileTerminalQueryReplyAuthority(PTY_A, 'phone'),
      size
    ]).toEqual([{ kind: 'idle' }, false, { cols: 120, rows: 40 }])
    refused = false
    const leading = runtime.updateDesktopViewport(PTY_A, { cols: 120, rows: 40 })
    const queued = fit()
    runtime.setMobileDisplayMode(PTY_A, 'desktop')
    await runtime.applyMobileDisplayMode(PTY_A)
    await Promise.all([leading, queued])
    expect([runtime.getMobileDisplayMode(PTY_A), size]).toEqual([
      'desktop',
      { cols: 120, rows: 40 }
    ])
    runtime.setMobileDisplayMode(PTY_A, 'auto')
    const accepted = fit()
    refused = true
    await Promise.all([accepted, fit(50)])
    expect([
      runtime.getDriver(PTY_A),
      runtime.isMobileTerminalQueryReplyAuthority(PTY_A, 'phone'),
      size
    ]).toEqual([{ kind: 'mobile', clientId: 'phone' }, true, { cols: 48, rows: 24 }])
  } finally {
    runtime.intentionalPtyStops.mark(PTY_A, 'reversible', null)
    await runtime.onPtyExit(PTY_A, 0)
  }
})
