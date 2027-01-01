import { describe, expect, it, vi } from 'vitest'
import { quietRuntimeNotifier } from '../../client/events/runtime-notifier.test-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

const WORKTREE_ID = 'repo::/tmp/wt-18191'
const TAB_ID = 'tab-lost-18191'
const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const PTY_ID = 'pty-cli-18191'

const recordPty = ({ parts }: OrcaRuntimeService, incarnationId: string) =>
  parts.registry.recordPtyWorktree(PTY_ID, WORKTREE_ID, { connected: true, incarnationId })

async function createPtyRuntime(options: {
  windowHasTab: boolean
  tabCloseError: Error
  siblingPtyIds?: string[]
  tabPinned?: boolean
}) {
  const runtime = new OrcaRuntimeService()
  const { records, tabClose, tabs, window } = runtime.parts
  const stoppedPtyIds: string[] = []
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    getForegroundProcess: async () => null,
    stopAndWait: async (ptyId) => {
      stoppedPtyIds.push(ptyId)
      return true
    },
    kill: (ptyId) => {
      stoppedPtyIds.push(ptyId)
      return true
    }
  })
  if (options.windowHasTab) {
    await runtime.parts.graph.syncWindowGraph(1, {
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
  Object.assign(window, {
    notifier: quietRuntimeNotifier({
      closeTerminalTab: async () => {
        throw options.tabCloseError
      },
      closeTerminal
    })
  })
  const handle = records.issuePtyHandle(recordPty(runtime, 'inc-18191'))
  Object.assign(records, {
    paneOfPty: () => ({
      tabId: TAB_ID,
      paneKey: `${TAB_ID}:${LEAF_ID}`,
      recordedAtGraphSequence: 1
    })
  })
  const handles = tabClose['handles']
  const closes = handles['closes']
  Object.assign(handles['ptySurfaces'], {
    resolve: () => ({ surface: { tab: { parentTabId: TAB_ID, leafId: LEAF_ID } } })
  })
  closes.panes.resolveTarget = () => 'last-pane'
  closes.saved.isTabPinned = () => options.tabPinned === true
  tabs.getPtyIdsForExplicitTabClose = () => [PTY_ID, ...(options.siblingPtyIds ?? [])]
  tabClose.closeMobileSessionTab = async () => {
    throw options.tabCloseError
  }
  return { runtime, handle, stoppedPtyIds, closeTerminal }
}

describe('OrcaRuntimeService.closeTerminalTab missing-tab verdict (#18191)', () => {
  it('refuses to stop a pinned tab and rethrows a successor incarnation on closeTab', async () => {
    const pinned = await createPtyRuntime({
      windowHasTab: false,
      tabCloseError: new Error('terminal_handle_stale'),
      tabPinned: true
    })
    await expect(pinned.runtime.parts.tabClose.closeTerminalTab(pinned.handle)).rejects.toThrow(
      'terminal_tab_pinned'
    )
    expect(pinned.stoppedPtyIds).toEqual([])

    const successor = await createPtyRuntime({
      windowHasTab: false,
      tabCloseError: new Error('terminal_handle_stale')
    })
    successor.runtime.parts.tabClose.closeMobileSessionTab = async () => {
      recordPty(successor.runtime, 'inc-successor')
      throw new Error('terminal_handle_stale')
    }
    await expect(
      successor.runtime.parts.tabClose.closeTerminalTab(successor.handle)
    ).rejects.toThrow('terminal_handle_stale')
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
    await expect(runtime.parts.tabClose.closeTerminalTab(handle)).rejects.toThrow(
      'terminal_handle_stale'
    )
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
    const { records, window } = created.runtime.parts
    const closeWindowTab = vi.fn(async () => {
      if (windowCloseError) {
        throw windowCloseError
      }
    })
    Object.assign(window, {
      notifier: quietRuntimeNotifier({
        closeTerminalTab: closeWindowTab,
        closeTerminal: created.closeTerminal
      })
    })
    Object.assign(records, {
      getLivePtyForHandle: () => null,
      getLiveLeafForHandle: () => ({
        leaf: { worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: LEAF_ID, ptyId: PTY_ID }
      })
    })
    return { ...created, closeWindowTab }
  }

  it('closeTerminal rethrows terminal_handle_stale when a successor took the PTY id before the window lost the tab', async () => {
    const { runtime, handle, stoppedPtyIds, closeWindowTab } = await createLeafRuntime(null)
    closeWindowTab.mockImplementation(async () => {
      recordPty(runtime, 'inc-successor')
      throw new Error('tab_not_found')
    })
    await expect(runtime.parts.tabClose.closeTerminal(handle)).rejects.toThrow(
      'terminal_handle_stale'
    )
    expect(stoppedPtyIds).toEqual([])
  })
})

describe('OrcaRuntimeService.closeTerminal tab_not_found verdict (#18191)', () => {
  it('returns the PTY stop verdict and spares siblings (and skips tab-wide window close when siblings exist)', async () => {
    const withSibling = await createPtyRuntime({
      windowHasTab: true,
      tabCloseError: new Error('tab_not_found'),
      siblingPtyIds: ['pty-other-sibling']
    })
    const siblingResult = await withSibling.runtime.parts.tabClose.closeTerminal(withSibling.handle)
    expect(siblingResult).toEqual({ handle: withSibling.handle, tabId: TAB_ID, ptyKilled: true })
    expect(withSibling.stoppedPtyIds).toEqual([PTY_ID])
    expect(withSibling.closeTerminal).not.toHaveBeenCalled()

    const solo = await createPtyRuntime({
      windowHasTab: true,
      tabCloseError: new Error('tab_not_found')
    })
    const soloResult = await solo.runtime.parts.tabClose.closeTerminal(solo.handle)
    expect(soloResult).toEqual({ handle: solo.handle, tabId: TAB_ID, ptyKilled: true })
    expect(solo.stoppedPtyIds).toEqual([PTY_ID])
    expect(solo.closeTerminal).toHaveBeenCalledWith(TAB_ID, WORKTREE_ID)
  })

  it('rethrows terminal_handle_stale without describing a successor PTY when the incarnation changed mid-close', async () => {
    const { runtime, handle, stoppedPtyIds, closeTerminal } = await createPtyRuntime({
      windowHasTab: false,
      tabCloseError: new Error('terminal_handle_stale')
    })
    runtime.parts.tabClose.closeMobileSessionTab = async () => {
      recordPty(runtime, 'inc-successor')
      throw new Error('terminal_handle_stale')
    }
    await expect(runtime.parts.tabClose.closeTerminal(handle)).rejects.toThrow(
      'terminal_handle_stale'
    )
    expect(stoppedPtyIds).toEqual([])
    expect(closeTerminal).not.toHaveBeenCalled()
  })
})
