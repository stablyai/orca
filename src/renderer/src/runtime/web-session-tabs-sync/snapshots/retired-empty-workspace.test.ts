import { afterEach, describe, expect, it } from 'vitest'
import {
  ENV,
  LEAF_ID,
  WT,
  makeSnapshot,
  makeState,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'
import { shouldBootstrapInitialWebRuntimeTerminal } from '../tracking/tracking-decisions'
import { applyWebSessionTabsSnapshot } from './snapshot-api'

afterEach(() => {
  resetWebSessionTabsSyncTestState()
})

describe('emptied remote workspaces with retired terminal surfaces', () => {
  it('suppresses initial terminal bootstrap and records an empty row when the host reports retired terminals', () => {
    const retiredSnapshot = makeSnapshot([], {
      retiredTerminalSurfaces: [
        {
          parentTabId: 'host-tab-1',
          leafId: LEAF_ID,
          ptyId: `${WT}@@host-tab-1`,
          terminal: 'handle-1'
        }
      ]
    })

    expect(
      shouldBootstrapInitialWebRuntimeTerminal({
        event: { ...retiredSnapshot, type: 'snapshot' },
        activeWorktreeId: WT,
        requestedInitialTerminal: false,
        snapshotIsFresh: true,
        localTerminalCount: 0,
        hasPersistedTerminalState: false,
        firstHostAnswer: true
      })
    ).toBe(false)

    const patched = applyWebSessionTabsSnapshot(
      makeState({ tabsByWorktree: {} }),
      retiredSnapshot,
      ENV
    )
    expect(Object.hasOwn(patched.tabsByWorktree ?? {}, WT)).toBe(true)
    expect(patched.tabsByWorktree?.[WT]).toEqual([])
  })

  it('keeps never-initialized empty snapshots without retired terminals eligible for initial bootstrap', () => {
    const neverInitializedSnapshot = makeSnapshot([])

    expect(
      shouldBootstrapInitialWebRuntimeTerminal({
        event: { ...neverInitializedSnapshot, type: 'snapshot' },
        activeWorktreeId: WT,
        requestedInitialTerminal: false,
        snapshotIsFresh: true,
        localTerminalCount: 0,
        hasPersistedTerminalState: false,
        firstHostAnswer: true
      })
    ).toBe(true)

    const patched = applyWebSessionTabsSnapshot(
      makeState({ tabsByWorktree: {} }),
      neverInitializedSnapshot,
      ENV
    )
    expect(Object.hasOwn(patched.tabsByWorktree ?? {}, WT)).toBe(false)
  })
})
