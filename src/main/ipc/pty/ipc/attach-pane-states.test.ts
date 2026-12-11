import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NEWER_DAEMON_HOLD_ERROR } from '../../../../shared/terminal/daemon/newer-daemon-hold'
import {
  clearHiddenRendererPtyDeliveryState,
  markRuntimeOwnedHiddenRendererPty
} from '../delivery/pty-hidden-delivery-gate'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { PtySpawnIpcArgs, PtySpawnIpcDeps } from './spawn-types'
import { attachPaneView } from './attach-pane'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const spawned = vi.hoisted(() => {
  const state: { calls: PtySpawnIpcArgs[]; hiddenTransitions: [string, boolean][] } = {
    calls: [],
    hiddenTransitions: []
  }
  return state
})

vi.mock('./spawn-run', () => ({
  runPtyIpcSpawn: async (_deps: unknown, args: PtySpawnIpcArgs) => {
    spawned.calls.push(args)
    return { id: args.sessionId }
  }
}))

const pane = { worktreeId: 'wt', tabId: 'tab', leafId: '44444444-4444-4444-8444-444444444444' }
type Found = Awaited<ReturnType<OrcaRuntimeService['settledPaneForAttach']>>

function depsWith(settledPaneForAttach: () => Promise<Found>, live = true): PtySpawnIpcDeps {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attachPaneView reads only these runtime and transition ports.
  return {
    getLocalPtyStartupPromise: () => undefined,
    transitionSpawnHiddenRendererPtyDeliveryState: (id: string, hidden: boolean) => {
      spawned.hiddenTransitions.push([id, hidden])
    },
    runtime: {
      settledPaneForAttach,
      isAttachedTerminalLive: () => live
    }
  } as unknown as PtySpawnIpcDeps
}

describe('attachPaneView ordering, visible attach, and held state', () => {
  beforeEach(() => {
    spawned.calls.length = 0
    spawned.hiddenTransitions.length = 0
  })

  it('awaits an in-flight start in main, then attaches a visible view with attachOnlyView', async () => {
    let settleStart!: (found: Found) => void
    const deps = depsWith(
      () =>
        new Promise<Found>((resolve) => {
          settleStart = resolve
        })
    )

    const attachPromise = attachPaneView(deps, {
      ...pane,
      cols: 120,
      rows: 40
    })
    await Promise.resolve()
    expect(spawned.calls).toEqual([])

    markRuntimeOwnedHiddenRendererPty('pty-from-inflight-start')
    settleStart({ ptyId: 'pty-from-inflight-start', consumed: true, resumable: false, start: null })
    try {
      await expect(attachPromise).resolves.toEqual({
        state: 'attached',
        terminal: { id: 'pty-from-inflight-start' }
      })
      expect(spawned.calls).toEqual([
        expect.objectContaining({
          sessionId: 'pty-from-inflight-start',
          attachOnlyView: true,
          cols: 120,
          rows: 40
        })
      ])
      expect(spawned.calls[0]).not.toHaveProperty('initiallyHidden')
      expect(spawned.calls[0]).not.toHaveProperty('command')
      expect(spawned.hiddenTransitions).toEqual([['pty-from-inflight-start', false]])
    } finally {
      clearHiddenRendererPtyDeliveryState('pty-from-inflight-start')
    }
  })

  it('returns held with reason without invoking runPtyIpcSpawn when main holds the pane', async () => {
    const deps = depsWith(async () => ({
      ptyId: undefined,
      consumed: false,
      resumable: false,
      start: { status: 'held', reason: NEWER_DAEMON_HOLD_ERROR }
    }))

    await expect(
      attachPaneView(deps, { ...pane, cols: 80, rows: 24, initiallyHidden: true })
    ).resolves.toEqual({
      state: 'held',
      reason: NEWER_DAEMON_HOLD_ERROR
    })
    expect(spawned.calls).toEqual([])
  })
})
