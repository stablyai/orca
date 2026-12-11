import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  forgetPaneStartOwnersForTab,
  paneStartOwner,
  resetPaneStartOwnersForTests,
  whenPaneStartOwnerSettles
} from './pane-start-owner'

const mocks = vi.hoisted(() => {
  const runtimeRpcCalls: { method: string; params: unknown }[] = []
  let layoutApplyHandlers: {
    apply?: () => void
    asToday?: () => void
    refused?: (code: string) => void
  } | null = null
  return {
    runtimeRpcCalls,
    getHandlers: () => layoutApplyHandlers,
    setHandlers: (handlers: typeof layoutApplyHandlers) => {
      layoutApplyHandlers = handlers
    }
  }
})

vi.mock('../../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

vi.mock('@/runtime/workspace-layout/frames/layout-frame-terminal-panes', () => ({
  layoutFrameTerminalTab: () => null
}))

vi.mock('@/lib/workspace/ownership/resolve-owner', () => ({
  runtimeEnvironmentIdUnlessTwin: () => null
}))

vi.mock('@/runtime/workspace-layout/commands/layout-apply-send', () => ({
  sendLayoutApply: (
    _state: unknown,
    _workspace: string,
    _command: unknown,
    handlers: { apply?: () => void; asToday?: () => void; refused?: (code: string) => void }
  ) => {
    mocks.setHandlers(handlers)
    return true
  }
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (_target: unknown, method: string, params: unknown) => {
    mocks.runtimeRpcCalls.push({ method, params })
    return Promise.resolve({ terminal: { ptyId: 'pty-should-not-start' } })
  }
}))

vi.mock('./terminal-workspace-routing', () => ({
  getRemoteConnectionIdForWorktree: () => null,
  worktreeUsesWslPath: () => false
}))

import { recordCreatedTerminalTabInLayoutOwner } from './terminal-tab-create-through-layout-owner'

const TAB_ID = 'refused-tab-1'
const LEAF_ID = '22222222-2222-4222-8222-222222222222'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`

describe('refused createTerminalTab starts no terminal anywhere', () => {
  beforeEach(() => {
    resetPaneStartOwnersForTests()
    mocks.runtimeRpcCalls.length = 0
    mocks.setHandlers(null)
  })

  it('closes the tab without settling the owner latch to window or firing terminal.create', () => {
    const closedTabs: { tabId: string; options: unknown }[] = []
    const pendingStartupByTabId: Record<string, unknown> = {
      [TAB_ID]: {
        command: 'codex',
        launchAgent: 'codex',
        launchConfig: { agentCommand: 'codex', agentArgs: '', agentEnv: {} },
        draftPrompt: 'DO_NOT_PASTE'
      }
    }
    const state = {
      pendingStartupByTabId,
      pendingInitialCwdByTabId: {},
      closeTab: (tabId: string, options: unknown) => {
        closedTabs.push({ tabId, options })
        // Real closeTab sweeps the pane's latch via retired-terminal-tab-state-sweep.
        forgetPaneStartOwnersForTab(tabId)
      }
    }
    const tab = {
      id: TAB_ID,
      worktreeId: 'wt-1',
      title: 'Codex',
      launchAgent: 'codex',
      createdAt: 1,
      sortOrder: 0,
      customTitle: null,
      color: null,
      ptyId: null
    }

    recordCreatedTerminalTabInLayoutOwner(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes only the state slice read by create refusal.
      state as never,
      {
        type: 'createTerminalTab',
        workspace: 'wt-1',
        tabId: TAB_ID,
        leafId: LEAF_ID,
        createdAt: 1,
        creation: { defaultTitle: 'Codex', launchAgent: 'codex' }
      },
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal tab and store fixture for main-start dispatch.
        tab: tab as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatch reads only this fixture's fields.
        store: { getState: () => state as never }
      }
    )

    // A mounted pane is waiting on the latch while main answers createTerminalTab.
    expect(paneStartOwner(PANE_KEY)).toBe('asking')
    const wokeWindowConnect = vi.fn()
    whenPaneStartOwnerSettles(PANE_KEY, wokeWindowConnect)

    mocks.getHandlers()?.refused?.('tab_not_found')

    expect(wokeWindowConnect).not.toHaveBeenCalled()
    expect(mocks.runtimeRpcCalls).toEqual([])
    expect(closedTabs).toEqual([{ tabId: TAB_ID, options: { reason: 'cleanup' } }])
    expect(paneStartOwner(PANE_KEY)).toBeUndefined()
  })
})
