import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NEWER_DAEMON_HOLD_ERROR } from '../../../../shared/terminal/daemon/newer-daemon-hold'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { PtySpawnIpcArgs, PtySpawnIpcDeps } from './spawn-types'
import { attachPaneView } from './attach-pane'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const spawnMock = vi.hoisted(() => ({
  calls: [] as PtySpawnIpcArgs[],
  impl: async (_deps: unknown, args: PtySpawnIpcArgs): Promise<unknown> => ({ id: args.sessionId })
}))

vi.mock('./spawn-run', () => ({
  runPtyIpcSpawn: (deps: unknown, args: PtySpawnIpcArgs) => {
    spawnMock.calls.push(args)
    return spawnMock.impl(deps, args)
  }
}))

const pane = { worktreeId: 'wt', tabId: 'tab', leafId: '44444444-4444-4444-8444-444444444444' }
type Found = Awaited<ReturnType<OrcaRuntimeService['settledPaneForAttach']>>

function depsWith(settledPaneForAttach: () => Promise<Found>): PtySpawnIpcDeps {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attachPaneView reads only these runtime and startup ports.
  return {
    getLocalPtyStartupPromise: () => undefined,
    transitionSpawnHiddenRendererPtyDeliveryState: () => {},
    runtime: {
      settledPaneForAttach,
      isAttachedTerminalLive: () => false
    }
  } as unknown as PtySpawnIpcDeps
}

describe('attachPaneView when a newer terminal service holds a bound main-started pane', () => {
  beforeEach(() => {
    spawnMock.calls.length = 0
  })

  it('returns { state: "held", reason } instead of throwing raw terminal_held_by_newer_daemon when attach-only spawn hits a newer daemon hold', async () => {
    spawnMock.impl = async () => {
      throw new Error(NEWER_DAEMON_HOLD_ERROR)
    }
    const deps = depsWith(async () => ({
      ptyId: 'pty-bound-before-restart',
      consumed: false,
      start: null
    }))

    await expect(attachPaneView(deps, { ...pane, cols: 80, rows: 24 })).resolves.toEqual({
      state: 'held',
      reason: NEWER_DAEMON_HOLD_ERROR
    })
  })
})
