import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExplicitCloseStop } from '../terminal-retirement/explicit-terminal-close-pty-stops'
import type { MainSurfacePublisher } from '../../terminal/surface/main-terminal-surface-publisher'
import type * as MainTerminalSurfaces from '../../terminal/surface/main-terminal-surfaces'

const mockState: {
  surfaces: {
    republish: () => void
    ownsWorkspace: (worktreeId: string) => boolean
    findPaneForPty: (ptyId: string) => { tabId: string; leafId: string } | null
    panesOfTab: (tabId: string) => { leafId: string; ptyId: string | null }[]
  } | null
} = vi.hoisted(() => ({
  surfaces: null
}))

vi.mock('../../terminal/surface/main-terminal-surfaces', async (importOriginal) => {
  const actual = await importOriginal<typeof MainTerminalSurfaces>()
  return {
    ...actual,
    startedMainTerminalSurfaces: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake exposing only the publisher methods called by closeMainOwnedPaneByHandle.
      mockState.surfaces as unknown as MainSurfacePublisher | null
  }
})

import { closeMainOwnedPaneByHandle, type MainHandleCloseHost } from './main-handle-close'

const WORKTREE_ID = 'repo::/wt/main'
const TAB_ID = 'tab-1'
const LEAF_ID = 'leaf-1'
const PTY_ID = 'pty-1'
const HANDLE = 'term_1'

function makeHost(overrides: Partial<MainHandleCloseHost> = {}): {
  host: MainHandleCloseHost
  applyLayoutCommand: ReturnType<typeof vi.fn<MainHandleCloseHost['applyLayoutCommand']>>
  stop: ReturnType<typeof vi.fn<MainHandleCloseHost['stop']>>
  describe: ReturnType<typeof vi.fn<MainHandleCloseHost['describe']>>
} {
  const applyLayoutCommand = vi.fn<MainHandleCloseHost['applyLayoutCommand']>(async () => ({
    ok: true,
    result: {}
  }))
  const stop = vi.fn<MainHandleCloseHost['stop']>(async () => ({ stopped: true }))
  const describe = vi.fn<MainHandleCloseHost['describe']>(
    (handle, tabId, ptyId, result: ExplicitCloseStop) =>
      result.stopped || !ptyId
        ? { handle, tabId, ptyKilled: result.stopped }
        : { handle, tabId, ptyKilled: false, ptyStopVerdict: 'unverifiable' }
  )
  const host: MainHandleCloseHost = {
    runtime: {},
    livePty: () => ({ ptyId: PTY_ID, worktreeId: WORKTREE_ID }),
    liveLeaf: () => ({ worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: LEAF_ID, ptyId: PTY_ID }),
    applyLayoutCommand,
    remoteSessionIdOf: () => undefined,
    stop,
    describe,
    ...overrides
  }
  return { host, applyLayoutCommand, stop, describe }
}

beforeEach(() => {
  mockState.surfaces = {
    republish: vi.fn(),
    ownsWorkspace: () => true,
    findPaneForPty: () => ({ tabId: TAB_ID, leafId: LEAF_ID }),
    panesOfTab: () => [{ leafId: LEAF_ID, ptyId: PTY_ID }]
  }
})

describe('closeMainOwnedPaneByHandle (#18191)', () => {
  it('returns null for a paneless live PTY on both pane and tab closes', async () => {
    mockState.surfaces!.findPaneForPty = () => null
    const { host, applyLayoutCommand } = makeHost()

    await expect(closeMainOwnedPaneByHandle(host, HANDLE, false)).resolves.toBeNull()
    await expect(closeMainOwnedPaneByHandle(host, HANDLE, true)).resolves.toBeNull()
    expect(applyLayoutCommand).not.toHaveBeenCalled()
  })

  it('throws terminal_handle_stale for a paneless leaf with no live PTY', async () => {
    mockState.surfaces!.panesOfTab = () => []
    const { host } = makeHost({
      livePty: () => null,
      liveLeaf: () => ({ worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: LEAF_ID, ptyId: null })
    })

    await expect(closeMainOwnedPaneByHandle(host, HANDLE, false)).rejects.toThrow(
      'terminal_handle_stale'
    )
    await expect(closeMainOwnedPaneByHandle(host, HANDLE, true)).rejects.toThrow(
      'terminal_handle_stale'
    )
  })

  it('handles concurrent tab_not_found by falling back when the PTY survives and throwing when it does not', async () => {
    const republish = vi.fn()
    mockState.surfaces!.republish = republish
    const livePty = vi
      .fn<MainHandleCloseHost['livePty']>()
      .mockReturnValue({ ptyId: PTY_ID, worktreeId: WORKTREE_ID })
    const { host } = makeHost({
      livePty,
      applyLayoutCommand: vi.fn<MainHandleCloseHost['applyLayoutCommand']>(async () => ({
        ok: false,
        code: 'tab_not_found'
      }))
    })

    await expect(closeMainOwnedPaneByHandle(host, HANDLE, true)).resolves.toBeNull()
    expect(republish).toHaveBeenCalledTimes(2)

    republish.mockClear()
    livePty
      .mockReturnValueOnce({ ptyId: PTY_ID, worktreeId: WORKTREE_ID })
      .mockReturnValueOnce(null)
    await expect(closeMainOwnedPaneByHandle(host, HANDLE, true)).rejects.toThrow(
      'terminal_handle_stale'
    )
    expect(republish).toHaveBeenCalledTimes(2)
  })

  it('reports the addressed stop verdict on wholeTab closes instead of hardcoding ptyKilled: false', async () => {
    const killed = makeHost()
    await expect(closeMainOwnedPaneByHandle(killed.host, HANDLE, true)).resolves.toEqual({
      handle: HANDLE,
      tabId: TAB_ID,
      ptyKilled: true,
      closeMode: 'tab'
    })
    expect(killed.stop).toHaveBeenCalledWith([PTY_ID], PTY_ID)
    expect(killed.describe).toHaveBeenCalledWith(HANDLE, TAB_ID, PTY_ID, { stopped: true })

    const unconfirmed = makeHost()
    unconfirmed.stop.mockResolvedValue({ stopped: false })
    await expect(closeMainOwnedPaneByHandle(unconfirmed.host, HANDLE, true)).resolves.toEqual({
      handle: HANDLE,
      tabId: TAB_ID,
      ptyKilled: false,
      ptyStopVerdict: 'unverifiable',
      closeMode: 'tab'
    })
  })

  it('returns null without closing layout for unowned workspaces', async () => {
    mockState.surfaces!.ownsWorkspace = () => false
    const { host, applyLayoutCommand } = makeHost()

    await expect(closeMainOwnedPaneByHandle(host, HANDLE, true)).resolves.toBeNull()
    expect(applyLayoutCommand).not.toHaveBeenCalled()
  })
})
