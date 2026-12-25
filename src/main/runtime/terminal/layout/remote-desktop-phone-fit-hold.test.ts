import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { terminalLayoutSnapshotSchema } from '../../../../shared/workspace-layout/terminal-topology/terminal-layout-snapshot-schema'
import {
  LEAF_A,
  PTY_A,
  TAB_ID,
  setupMainOwnedWorkspace
} from './main-owned-workspace-runtime-fixture'

async function heldPhoneFitWithDesktopViewer(mobileAutoRestoreFitMs?: number) {
  const workspace = await setupMainOwnedWorkspace({ mobileAutoRestoreFitMs })
  const { runtime } = workspace
  const sizes = new Map([[PTY_A, { cols: 120, rows: 32 }]])
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    resize: (ptyId, cols, rows) => {
      sizes.set(ptyId, { cols, rows })
      return true
    },
    getSize: (ptyId) => sizes.get(ptyId) ?? null
  })
  await runtime.updateRemoteDesktopViewer(PTY_A, 'desk-stream', 'desk', 120, 32)
  await runtime.handleMobileSubscribe(PTY_A, 'phone', { cols: 45, rows: 20 })
  runtime.setMobileDisplayMode(PTY_A, 'auto')
  await runtime.applyMobileDisplayMode(PTY_A)
  expect(sizes.get(PTY_A)).toEqual({ cols: 45, rows: 20 })
  return { ...workspace, size: () => sizes.get(PTY_A) }
}

async function restartedPhoneFit(measureBeforeRestart = false) {
  const first = await heldPhoneFitWithDesktopViewer()
  first.runtime.onClientDisconnected('phone')
  if (measureBeforeRestart) {
    first.runtime.recordRendererGeometry(PTY_A, 130, 40)
  }
  await first.runtime.flushPaneGrids()
  const layout = terminalLayoutSnapshotSchema.parse(first.session().terminalLayoutsByTabId[TAB_ID])
  const { runtime, setSession, session } = await setupMainOwnedWorkspace()
  setSession({ ...session(), terminalLayoutsByTabId: { [TAB_ID]: layout } })
  let refuse = false
  let grid = { cols: 45, rows: 20 }
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => grid,
    resize: (_, cols, rows) => {
      if (refuse) {
        refuse = false
        return false
      }
      grid = { cols, rows }
      return true
    }
  })
  return {
    runtime,
    size: () => grid,
    session,
    refuseNextResize: () => {
      refuse = true
    }
  }
}

describe('phone fit hold with a remote desktop viewer attached', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps an indefinite hold through phone departure and passive desktop updates until Restore', async () => {
    const { runtime, size } = await heldPhoneFitWithDesktopViewer()

    runtime.handleMobileUnsubscribe(PTY_A, 'phone')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(size()).toEqual({ cols: 45, rows: 20 })

    await runtime.handleMobileSubscribe(PTY_A, 'phone', { cols: 45, rows: 20 })
    expect(runtime.getMobileDisplayMode(PTY_A)).toBe('auto')
    runtime.onClientDisconnected('phone')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(size()).toEqual({ cols: 45, rows: 20 })

    await runtime.refreshRemoteDesktopViewer(PTY_A, 'desk', 130, 40)
    await runtime.unregisterRemoteDesktopViewer(PTY_A, 'desk-stream')
    await runtime.updateRemoteDesktopViewer(PTY_A, 'desk-stream-2', 'desk', 130, 40, false)
    expect(size()).toEqual({ cols: 45, rows: 20 })

    expect(await runtime.reclaimTerminalForDesktop(PTY_A)).toBe(true)
    expect(size()).toEqual({ cols: 130, rows: 40 })
  })

  it('keeps the held grid through initial, repeated and changed preview claims until Restore', async () => {
    const { runtime, size } = await heldPhoneFitWithDesktopViewer()
    runtime.onClientDisconnected('phone')
    for (const id of ['dashboard-preview:remote', 'dashboard-popout:1']) {
      for (const cols of [118, 118, 119]) {
        await runtime.updateRemoteDesktopViewer(PTY_A, id, id, cols, 35)
        expect(size()).toEqual({ cols: 45, rows: 20 })
      }
    }
    await runtime.handleMobileSubscribe(PTY_A, 'phone', { cols: 45, rows: 20 })
    expect(runtime.getMobileDisplayMode(PTY_A)).toBe('auto')
    runtime.onClientDisconnected('phone')
    await runtime.reclaimTerminalForDesktop(PTY_A)
    expect(size()).toEqual({ cols: 119, rows: 35 })
  })

  it.each(['phone', 'preview'])(
    'resumes a saved phone grid when %s reconnects first',
    async (firstViewer) => {
      const { runtime, size } = await restartedPhoneFit()
      if (firstViewer === 'preview') {
        await runtime.updateRemoteDesktopViewer(PTY_A, 'board', 'dashboard-preview:board', 119, 35)
        expect(size()).toEqual({ cols: 45, rows: 20 })
      }
      await runtime.handleMobileSubscribe(PTY_A, 'phone', { cols: 47, rows: 21 })
      expect(size()).toEqual({ cols: 45, rows: 20 })
      expect(runtime.getDriver(PTY_A).kind).toBe('idle')
      runtime.setMobileDisplayMode(PTY_A, 'auto')
      await runtime.applyMobileDisplayMode(PTY_A)
      expect(size()).toEqual({ cols: 47, rows: 21 })
      runtime.onClientDisconnected('phone')
      await runtime.reclaimTerminalForDesktop(PTY_A)
      expect(size()).toEqual(
        firstViewer === 'preview' ? { cols: 119, rows: 35 } : { cols: 120, rows: 32 }
      )
    }
  )

  it.each(['preview', 'host'])('restores the %s grid before a phone reconnects', async (target) => {
    const { runtime, size } = await restartedPhoneFit()
    if (target === 'preview') {
      await runtime.updateRemoteDesktopViewer(PTY_A, 'board', 'dashboard-preview:board', 119, 35)
    }
    expect(await runtime.reclaimTerminalForDesktop(PTY_A)).toBe(true)
    expect(size()).toEqual(target === 'preview' ? { cols: 119, rows: 35 } : { cols: 120, rows: 32 })
  })

  it.each(['before', 'after'])('restores desktop geometry measured %s restart', async (when) => {
    const { runtime, size } = await restartedPhoneFit(when === 'before')
    if (when === 'after') {
      runtime.recordRendererGeometry(PTY_A, 130, 40)
    }
    expect(size()).toEqual({ cols: 45, rows: 20 })
    expect(await runtime.reclaimTerminalForDesktop(PTY_A)).toBe(true)
    expect(size()).toEqual({ cols: 130, rows: 40 })
  })

  it.each(['restore', 'toggle'])(
    'reports the phone grid and allows retry after a refused %s',
    async (action) => {
      const { runtime, refuseNextResize, size } = await restartedPhoneFit()
      await runtime.handleMobileSubscribe(PTY_A, 'phone')
      const events: unknown[] = []
      runtime.subscribeToTerminalResize(PTY_A, (event) => events.push(event))
      refuseNextResize()
      const restore = () => {
        if (action === 'restore') {
          return runtime.reclaimTerminalForDesktop(PTY_A)
        }
        runtime.setMobileDisplayMode(PTY_A, 'desktop')
        return runtime.applyMobileDisplayMode(PTY_A)
      }
      expect(await restore()).toBe(false)
      expect(events).toEqual([
        expect.objectContaining({
          cols: 45,
          rows: 20,
          displayMode: 'phone',
          reason: 'restore-failed'
        })
      ])
      expect(await restore()).toBe(true)
      expect(size()).toEqual({ cols: 120, rows: 32 })
    }
  )

  it('clears the saved phone hold when the desktop takes the same grid', async () => {
    const { runtime, session } = await restartedPhoneFit()
    await runtime.updateDesktopViewport(PTY_A, { cols: 45, rows: 20 })
    await runtime.flushPaneGrids()
    expect(session().terminalLayoutsByTabId[TAB_ID].lastGridsByLeafId?.[LEAF_A]).toEqual({
      cols: 45,
      rows: 20
    })
  })

  it('does not revive a released grid if a measurement arrives before the desktop resize is saved', async () => {
    const { runtime, session } = await restartedPhoneFit()
    runtime.onExternalPtyResize(PTY_A, 45, 20)
    runtime.recordRendererGeometry(PTY_A, 130, 40)
    await runtime.flushPaneGrids()
    expect(session().terminalLayoutsByTabId[TAB_ID].lastGridsByLeafId?.[LEAF_A]).toEqual({
      cols: 45,
      rows: 20
    })
    expect(await runtime.reclaimTerminalForDesktop(PTY_A)).toBe(false)
  })

  it('keeps an equal-size desktop takeover when the pane sleeps before the save', async () => {
    const { runtime, session } = await restartedPhoneFit()
    await runtime.updateDesktopViewport(PTY_A, { cols: 45, rows: 20 })
    runtime.intentionalPtyStops.mark(PTY_A, 'reversible', null)
    await runtime.onPtyExit(PTY_A, 0)
    expect(session().terminalLayoutsByTabId[TAB_ID].lastGridsByLeafId?.[LEAF_A]).toEqual({
      cols: 45,
      rows: 20
    })
  })

  it('saves the latest desktop measurement on sleep', async () => {
    const { runtime, session } = await heldPhoneFitWithDesktopViewer()
    await runtime.flushPaneGrids()
    runtime.recordRendererGeometry(PTY_A, 130, 40)
    runtime.intentionalPtyStops.mark(PTY_A, 'reversible', null)
    await runtime.onPtyExit(PTY_A, 0)
    expect(session().terminalLayoutsByTabId[TAB_ID].lastGridsByLeafId?.[LEAF_A]).toEqual({
      cols: 45,
      rows: 20,
      desktopBeforePhone: { cols: 130, rows: 40 }
    })
  })

  it('ignores a departing socket after another phone has taken control', async () => {
    const { runtime, size } = await heldPhoneFitWithDesktopViewer(5_000)
    runtime.handleMobileUnsubscribe(PTY_A, 'phone')
    await runtime.handleMobileSubscribe(PTY_A, 'second', { cols: 50, rows: 27 })
    runtime.onClientDisconnected('phone')
    expect(runtime.getDriver(PTY_A)).toEqual({ kind: 'mobile', clientId: 'second' })
    expect(size()).toEqual({ cols: 50, rows: 27 })
  })

  it('saves the desktop baseline when a pending timed hold becomes indefinite', async () => {
    const { runtime, session } = await heldPhoneFitWithDesktopViewer(5000)
    runtime.handleMobileUnsubscribe(PTY_A, 'phone')
    await runtime.flushPaneGrids()
    runtime.setMobileAutoRestoreFitMs(null)
    await runtime.flushPaneGrids()
    expect(session().terminalLayoutsByTabId[TAB_ID].lastGridsByLeafId?.[LEAF_A]).toEqual({
      cols: 45,
      rows: 20,
      desktopBeforePhone: { cols: 120, rows: 32 }
    })
  })

  it('gives a finite hold back when its window ends, not at soft-leave', async () => {
    const { runtime, size } = await heldPhoneFitWithDesktopViewer(5_000)

    runtime.handleMobileUnsubscribe(PTY_A, 'phone')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(size()).toEqual({ cols: 45, rows: 20 })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(size()).toEqual({ cols: 120, rows: 32 })
  })

  it('gives a finite hold back when the phone disconnects inside its window', async () => {
    const { runtime, size } = await heldPhoneFitWithDesktopViewer(5_000)

    runtime.handleMobileUnsubscribe(PTY_A, 'phone')
    await vi.advanceTimersByTimeAsync(1_000)
    runtime.onClientDisconnected('phone')
    await vi.advanceTimersByTimeAsync(100)
    expect(size()).toEqual({ cols: 120, rows: 32 })
  })
})
