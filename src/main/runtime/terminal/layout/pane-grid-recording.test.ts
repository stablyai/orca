import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { PaneGridRecorder, startGridToRecord } from './pane-grid-recording'

type Grid = { cols: number; rows: number }

// One pane `tab:leaf` bound to terminal `pty-1`; `setPaneGrid` writes land in its saved grids.
function harness(saved?: Grid) {
  const lastGridsByLeafId: Record<string, Grid> = saved ? { leaf: saved } : {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the recorder reads.
  const session = {
    tabsByWorktree: { ws: [{ id: 'tab' }] },
    terminalLayoutsByTabId: { tab: { ptyIdsByLeafId: { leaf: 'pty-1' }, lastGridsByLeafId } }
  } as unknown as WorkspaceSessionState
  const recorder = new PaneGridRecorder({
    sessions: () => [session],
    apply: async (command) => {
      if (command.type === 'setPaneGrid') {
        lastGridsByLeafId[command.leafId] = command.grid
      }
    }
  })
  return { recorder, saved: () => lastGridsByLeafId.leaf }
}

/** What a spawn commit records for its start, through the real recorder. */
function commitStart(
  recorder: PaneGridRecorder,
  committed: Grid,
  unmeasured: boolean,
  coldRestore?: Grid
): void {
  const start = startGridToRecord(coldRestore, committed, unmeasured)
  if (start) {
    recorder.recordStart('pty-1', start.grid, start.keepSaved)
  }
}

describe('PaneGridRecorder start grids', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('never lets a start grid replace a resize, in either order', async () => {
    const first = harness()
    first.recorder.record('pty-1', { cols: 90, rows: 30 })
    await vi.runAllTimersAsync()
    commitStart(first.recorder, { cols: 120, rows: 40 }, false)
    await vi.runAllTimersAsync()
    expect(first.saved()).toEqual({ cols: 90, rows: 30 })

    const pending = harness()
    pending.recorder.record('pty-1', { cols: 90, rows: 30 })
    commitStart(pending.recorder, { cols: 120, rows: 40 }, false)
    await vi.runAllTimersAsync()
    expect(pending.saved()).toEqual({ cols: 90, rows: 30 })

    const later = harness()
    commitStart(later.recorder, { cols: 120, rows: 40 }, false)
    later.recorder.record('pty-1', { cols: 90, rows: 30 })
    await vi.runAllTimersAsync()
    expect(later.saved()).toEqual({ cols: 90, rows: 30 })
  })

  it('saves a measured start, but never an unmeasured one over or in place of a saved grid', async () => {
    const measured = harness()
    commitStart(measured.recorder, { cols: 66, rows: 59 }, false)
    await vi.runAllTimersAsync()
    expect(measured.saved()).toEqual({ cols: 66, rows: 59 })

    const hidden = harness({ cols: 66, rows: 59 })
    commitStart(hidden.recorder, { cols: 80, rows: 24 }, true)
    await vi.runAllTimersAsync()
    expect(hidden.saved()).toEqual({ cols: 66, rows: 59 })

    const headless = harness()
    commitStart(headless.recorder, { cols: 120, rows: 40 }, true)
    await vi.runAllTimersAsync()
    expect(headless.saved()).toBeUndefined()

    const restoredOverSaved = harness({ cols: 66, rows: 59 })
    commitStart(restoredOverSaved.recorder, { cols: 80, rows: 24 }, true, { cols: 100, rows: 30 })
    await vi.runAllTimersAsync()
    expect(restoredOverSaved.saved()).toEqual({ cols: 66, rows: 59 })

    const restoredUnsaved = harness()
    commitStart(restoredUnsaved.recorder, { cols: 80, rows: 24 }, true, { cols: 100, rows: 30 })
    await vi.runAllTimersAsync()
    expect(restoredUnsaved.saved()).toEqual({ cols: 100, rows: 30 })
  })

  it('drops a pending phone grid before an unmeasured start reuses the terminal id', async () => {
    const { recorder, saved } = harness()
    recorder.record('pty-1', { cols: 45, rows: 20, desktopBeforePhone: { cols: 120, rows: 32 } })
    recorder.forget('pty-1')
    commitStart(recorder, { cols: 120, rows: 40 }, true)
    await recorder.flush()
    expect(saved()).toBeUndefined()
  })

  it('records a start again once the exited terminal id is reused', async () => {
    const { recorder, saved } = harness()
    recorder.record('pty-1', { cols: 90, rows: 30 })
    await vi.runAllTimersAsync()
    recorder.forget('pty-1')
    commitStart(recorder, { cols: 70, rows: 20 }, false)
    await vi.runAllTimersAsync()
    expect(saved()).toEqual({ cols: 70, rows: 20 })
  })
})
