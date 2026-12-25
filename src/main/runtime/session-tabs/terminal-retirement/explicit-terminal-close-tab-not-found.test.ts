import { describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'

const WORKTREE_ID = 'repo::/tmp/wt-18191'
const TAB_ID = 'tab-lost-18191'
const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const PTY_ID = 'pty-cli-18191'

type TestRuntimeInternals = {
  notifier: {
    closeTerminalTab?: (
      tabId: string,
      worktreeId: string,
      options?: { localPtyTeardownOwnedExternally?: boolean }
    ) => Promise<void>
    closeTerminal?: (tabId: string, worktreeId: string) => void
  } | null
  ptyController: {
    stopAndWait: (ptyId: string) => Promise<boolean>
    kill: (ptyId: string) => boolean
  }
  closeMobileSessionTab: (...args: unknown[]) => Promise<unknown>
  resolvePtyTabCloseSurfaceAuthority: (...args: unknown[]) => unknown
  resolveTerminalCloseTarget: (...args: unknown[]) => 'last-pane' | 'pane' | 'absent' | 'tab'
  paneOfPty: (...args: unknown[]) => {
    tabId: string | null
    paneKey: string | null
    recordedAtGraphSequence: number
  }
  getPtyIdsForExplicitTabClose: (...args: unknown[]) => string[]
  getLivePtyForHandle: (handle: string) => null
  getLiveLeafForHandle: (handle: string) => {
    leaf: { worktreeId: string; tabId: string; leafId: string; ptyId: string }
  }
  isTabPinnedInAnySession: (worktreeId: string, tabId: string) => boolean
  recordPtyWorktree: (
    ptyId: string,
    worktreeId: string,
    state: { connected: boolean; incarnationId: string }
  ) => unknown
  issuePtyHandle: (pty: unknown) => string
}

function asInternals(runtime: OrcaRuntimeService): TestRuntimeInternals {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise OrcaRuntimeService.closeTerminal against real runtime state.
  return runtime as unknown as TestRuntimeInternals
}

async function createPtyRuntime(options: {
  windowHasTab: boolean
  tabCloseError: Error
  siblingPtyIds?: string[]
  tabPinned?: boolean
}) {
  const runtime = new OrcaRuntimeService()
  const internals = asInternals(runtime)
  const stoppedPtyIds: string[] = []
  internals.ptyController = {
    stopAndWait: vi.fn(async (ptyId: string) => {
      stoppedPtyIds.push(ptyId)
      return true
    }),
    kill: vi.fn((ptyId: string) => {
      stoppedPtyIds.push(ptyId)
      return true
    })
  }
  if (options.windowHasTab) {
    await runtime.syncWindowGraph(1, {
      tabs: [
        {
          tabId: TAB_ID,
          worktreeId: WORKTREE_ID,
          title: 'bash',
          activeLeafId: LEAF_ID,
          layout: { type: 'leaf', leafId: LEAF_ID }
        }
      ],
      leaves: []
    })
  }
  const closeTerminal = vi.fn()
  internals.notifier = {
    closeTerminalTab: vi.fn(async () => {
      throw options.tabCloseError
    }),
    closeTerminal
  }
  const pty = internals.recordPtyWorktree(PTY_ID, WORKTREE_ID, {
    connected: true,
    incarnationId: 'inc-18191'
  })
  const handle = internals.issuePtyHandle(pty)
  internals.paneOfPty = () => ({
    tabId: TAB_ID,
    paneKey: `${TAB_ID}:${LEAF_ID}`,
    recordedAtGraphSequence: 1
  })
  internals.resolvePtyTabCloseSurfaceAuthority = () => ({
    surface: { tab: { parentTabId: TAB_ID, leafId: LEAF_ID } }
  })
  internals.resolveTerminalCloseTarget = () => 'last-pane'
  internals.getPtyIdsForExplicitTabClose = () => [PTY_ID, ...(options.siblingPtyIds ?? [])]
  internals.isTabPinnedInAnySession = () => options.tabPinned === true
  internals.closeMobileSessionTab = vi.fn(async () => {
    throw options.tabCloseError
  })
  return { runtime, handle, stoppedPtyIds, closeTerminal }
}

describe('OrcaRuntimeService.closeTerminalTab missing-tab verdict (#18191)', () => {
  it('returns the PTY stop verdict when the tab is already missing from the host session', async () => {
    for (const code of ['terminal_handle_stale', 'tab_not_found'] as const) {
      const { runtime, handle, stoppedPtyIds, closeTerminal } = await createPtyRuntime({
        windowHasTab: false,
        tabCloseError: new Error(code),
        siblingPtyIds: ['pty-other-sibling']
      })
      await expect(runtime.closeTerminalTab(handle)).resolves.toEqual({
        handle,
        tabId: TAB_ID,
        ptyKilled: true,
        closeMode: 'tab'
      })
      expect(stoppedPtyIds).toEqual([PTY_ID])
      expect(closeTerminal).not.toHaveBeenCalled()
    }
  })

  it('refuses to stop a pinned tab and rethrows a successor incarnation on closeTab', async () => {
    const pinned = await createPtyRuntime({
      windowHasTab: false,
      tabCloseError: new Error('terminal_handle_stale'),
      tabPinned: true
    })
    await expect(pinned.runtime.closeTerminalTab(pinned.handle)).rejects.toThrow(
      'terminal_tab_pinned'
    )
    expect(pinned.stoppedPtyIds).toEqual([])

    const successor = await createPtyRuntime({
      windowHasTab: false,
      tabCloseError: new Error('terminal_handle_stale')
    })
    const internals = asInternals(successor.runtime)
    internals.closeMobileSessionTab = vi.fn(async () => {
      internals.recordPtyWorktree(PTY_ID, WORKTREE_ID, {
        connected: true,
        incarnationId: 'inc-successor'
      })
      throw new Error('terminal_handle_stale')
    })
    await expect(successor.runtime.closeTerminalTab(successor.handle)).rejects.toThrow(
      'terminal_handle_stale'
    )
    expect(successor.stoppedPtyIds).toEqual([])
  })
})

describe('OrcaRuntimeService.closeTerminalTab stale authority while the window shows the tab', () => {
  it('rethrows terminal_handle_stale and stops nothing', async () => {
    const { runtime, handle, stoppedPtyIds } = await createPtyRuntime({
      windowHasTab: true,
      tabCloseError: new Error('terminal_handle_stale'),
      siblingPtyIds: ['pty-other-sibling']
    })
    await expect(runtime.closeTerminalTab(handle)).rejects.toThrow('terminal_handle_stale')
    expect(stoppedPtyIds).toEqual([])
  })
})

describe('OrcaRuntimeService.closeTerminalTab leaf whose tab the host session lost', () => {
  async function createLeafRuntime(windowCloseError: Error | null) {
    const created = await createPtyRuntime({
      windowHasTab: true,
      tabCloseError: new Error('tab_not_found'),
      siblingPtyIds: ['pty-other-sibling']
    })
    const internals = asInternals(created.runtime)
    const closeWindowTab = vi.fn(async () => {
      if (windowCloseError) {
        throw windowCloseError
      }
    })
    internals.notifier = { closeTerminalTab: closeWindowTab, closeTerminal: created.closeTerminal }
    internals.getLivePtyForHandle = () => null
    internals.getLiveLeafForHandle = () => ({
      leaf: { worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: LEAF_ID, ptyId: PTY_ID }
    })
    return { ...created, closeWindowTab }
  }

  it('closes the tab the window still shows and stops its PTYs', async () => {
    const { runtime, handle, stoppedPtyIds, closeWindowTab } = await createLeafRuntime(null)
    await expect(runtime.closeTerminalTab(handle)).resolves.toEqual({
      handle,
      tabId: TAB_ID,
      ptyKilled: true,
      closeMode: 'tab'
    })
    expect(closeWindowTab).toHaveBeenCalledWith(TAB_ID, WORKTREE_ID, {
      localPtyTeardownOwnedExternally: true
    })
    expect(stoppedPtyIds).toEqual([PTY_ID, 'pty-other-sibling'])
  })

  it('closeTerminal rethrows terminal_handle_stale when a successor took the PTY id before the window lost the tab', async () => {
    const { runtime, handle, stoppedPtyIds, closeWindowTab } = await createLeafRuntime(null)
    closeWindowTab.mockImplementation(async () => {
      asInternals(runtime).recordPtyWorktree(PTY_ID, WORKTREE_ID, {
        connected: true,
        incarnationId: 'inc-successor'
      })
      throw new Error('tab_not_found')
    })
    await expect(runtime.closeTerminal(handle)).rejects.toThrow('terminal_handle_stale')
    expect(stoppedPtyIds).toEqual([])
  })

  it('stops only the addressed PTY when the window lost the tab too', async () => {
    const { runtime, handle, stoppedPtyIds } = await createLeafRuntime(new Error('tab_not_found'))
    await expect(runtime.closeTerminalTab(handle)).resolves.toEqual({
      handle,
      tabId: TAB_ID,
      ptyKilled: true,
      closeMode: 'tab'
    })
    expect(stoppedPtyIds).toEqual([PTY_ID])
  })
})

describe('OrcaRuntimeService.closeTerminal tab_not_found verdict (#18191)', () => {
  it('returns the PTY stop verdict and spares siblings (and skips tab-wide window close when siblings exist)', async () => {
    const withSibling = await createPtyRuntime({
      windowHasTab: true,
      tabCloseError: new Error('tab_not_found'),
      siblingPtyIds: ['pty-other-sibling']
    })
    const siblingResult = await withSibling.runtime.closeTerminal(withSibling.handle)
    expect(siblingResult).toEqual({ handle: withSibling.handle, tabId: TAB_ID, ptyKilled: true })
    expect(withSibling.stoppedPtyIds).toEqual([PTY_ID])
    expect(withSibling.closeTerminal).not.toHaveBeenCalled()

    const solo = await createPtyRuntime({
      windowHasTab: true,
      tabCloseError: new Error('tab_not_found')
    })
    const soloResult = await solo.runtime.closeTerminal(solo.handle)
    expect(soloResult).toEqual({ handle: solo.handle, tabId: TAB_ID, ptyKilled: true })
    expect(solo.stoppedPtyIds).toEqual([PTY_ID])
    expect(solo.closeTerminal).toHaveBeenCalledWith(TAB_ID, WORKTREE_ID)
  })

  it('returns the PTY stop verdict when a headless/restarted surface close reports terminal_handle_stale or tab_not_found', async () => {
    for (const code of ['terminal_handle_stale', 'tab_not_found'] as const) {
      const { runtime, handle, stoppedPtyIds, closeTerminal } = await createPtyRuntime({
        windowHasTab: false,
        tabCloseError: new Error(code)
      })
      const result = await runtime.closeTerminal(handle)
      expect(result).toEqual({ handle, tabId: TAB_ID, ptyKilled: true })
      expect(stoppedPtyIds).toEqual([PTY_ID])
      expect(closeTerminal).not.toHaveBeenCalled()
    }
  })

  it('refuses to stop a pinned tab even when tab lookup fails with tab_not_found or terminal_tab_pinned', async () => {
    for (const opts of [
      { tabCloseError: new Error('terminal_tab_pinned'), tabPinned: false },
      { tabCloseError: new Error('tab_not_found'), tabPinned: true }
    ]) {
      const { runtime, handle, stoppedPtyIds, closeTerminal } = await createPtyRuntime({
        windowHasTab: true,
        ...opts
      })
      await expect(runtime.closeTerminal(handle)).rejects.toThrow('terminal_tab_pinned')
      expect(stoppedPtyIds).toEqual([])
      expect(closeTerminal).not.toHaveBeenCalled()
    }
  })

  it('rethrows terminal_handle_stale without describing a successor PTY when the incarnation changed mid-close', async () => {
    const { runtime, handle, stoppedPtyIds, closeTerminal } = await createPtyRuntime({
      windowHasTab: false,
      tabCloseError: new Error('terminal_handle_stale')
    })
    const internals = asInternals(runtime)
    internals.closeMobileSessionTab = vi.fn(async () => {
      internals.recordPtyWorktree(PTY_ID, WORKTREE_ID, {
        connected: true,
        incarnationId: 'inc-successor'
      })
      throw new Error('terminal_handle_stale')
    })
    await expect(runtime.closeTerminal(handle)).rejects.toThrow('terminal_handle_stale')
    expect(stoppedPtyIds).toEqual([])
    expect(closeTerminal).not.toHaveBeenCalled()
  })
})
