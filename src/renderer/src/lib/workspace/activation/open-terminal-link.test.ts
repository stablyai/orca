import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '../../../../../shared/workspace-layout/terminal-tab-types'

type MockEnvironment = { id: string; name: string; runtimeId?: string | null }

type MockStoreState = {
  tabsByWorktree: Record<string, TerminalTab[]>
  terminalLayoutsByTabId: Record<string, TerminalLayoutSnapshot>
  ptyIdsByTabId: Record<string, string[]>
  runtimeEnvironments: MockEnvironment[]
  fetchRuntimeEnvironmentRepos: ReturnType<typeof vi.fn<(environmentId: string) => Promise<void>>>
}

function makeTab(id: string, worktreeId: string, ptyId: string | null = null): TerminalTab {
  return {
    id,
    ptyId,
    worktreeId,
    title: id,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

function makeLeafLayout(leafId: string, ptyId: string): TerminalLayoutSnapshot {
  return {
    root: { type: 'leaf', leafId },
    activeLeafId: leafId,
    expandedLeafId: null,
    ptyIdsByLeafId: { [leafId]: ptyId }
  }
}

const mocks = vi.hoisted(() => {
  const state: MockStoreState = {
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    ptyIdsByTabId: {},
    runtimeEnvironments: [],
    fetchRuntimeEnvironmentRepos: vi.fn(async () => {})
  }
  return {
    state,
    activateAndRevealWorkspace: vi.fn(() => true),
    activateTabAndFocusPane: vi.fn(),
    activateTerminalTabOnOwner: vi.fn<() => Promise<boolean> | null>(() => null),
    callRuntimeRpc: vi.fn(),
    toastInfo: vi.fn()
  }
})

vi.mock('sonner', () => ({
  toast: { info: mocks.toastInfo }
}))

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => mocks.state
  }
}))

vi.mock('./worktree-activation', () => ({
  activateAndRevealWorkspace: mocks.activateAndRevealWorkspace
}))

vi.mock('@/lib/workspace/tabs/activate-tab-and-focus-pane', () => ({
  activateTabAndFocusPane: mocks.activateTabAndFocusPane
}))

vi.mock('@/lib/workspace/tabs/terminal-tab-owner-activation', () => ({
  activateTerminalTabOnOwner: mocks.activateTerminalTabOnOwner
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: mocks.callRuntimeRpc
}))

import {
  checkLocalDesktopTerminalTarget,
  matchesLocalDesktopHostIdentity,
  openDesktopTerminalLink,
  revealTerminalOnDesktopHost
} from './open-terminal-link'

describe('openDesktopTerminalLink and revealTerminalOnDesktopHost', () => {
  beforeEach(() => {
    mocks.state.tabsByWorktree = {}
    mocks.state.terminalLayoutsByTabId = {}
    mocks.state.ptyIdsByTabId = {}
    mocks.state.runtimeEnvironments = []
    mocks.state.fetchRuntimeEnvironmentRepos.mockReset()
    mocks.state.fetchRuntimeEnvironmentRepos.mockResolvedValue(undefined)
    mocks.activateAndRevealWorkspace.mockReset()
    mocks.activateAndRevealWorkspace.mockReturnValue(true)
    mocks.activateTabAndFocusPane.mockReset()
    mocks.activateTerminalTabOnOwner.mockReset()
    mocks.activateTerminalTabOnOwner.mockReturnValue(null)
    mocks.callRuntimeRpc.mockReset()
    mocks.toastInfo.mockReset()
    vi.stubGlobal('window', {
      api: {
        runtime: {
          getStatus: vi.fn(async () => ({
            runtimeId: 'rt-local-mac',
            machineName: 'Studio Mac',
            hostDescriptor: { installationId: 'install-local-mac' }
          }))
        },
        runtimeEnvironments: {
          list: vi.fn(async () => mocks.state.runtimeEnvironments)
        }
      }
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('reloads paired server repos when the tab is absent locally and awaits owner activation result', async () => {
    // Workspace activates, but tab is not mirrored locally before reload; owner activation fails on retry.
    mocks.activateTerminalTabOnOwner.mockReturnValue(Promise.resolve(false))

    const failed = await revealTerminalOnDesktopHost({
      environmentId: 'env-build',
      worktreeId: 'wt-1',
      tabId: 'tab-1',
      leafId: 'leaf-1'
    })
    expect(failed).toBe(false)
    expect(mocks.state.fetchRuntimeEnvironmentRepos).toHaveBeenCalledWith('env-build')
    expect(mocks.activateTerminalTabOnOwner).toHaveBeenCalledWith(
      'wt-1',
      'web-terminal-tab-1',
      'leaf-1',
      'env-build'
    )

    // When repo reload mirrors the tab locally, the retry selects it and returns true.
    mocks.state.fetchRuntimeEnvironmentRepos.mockImplementationOnce(async () => {
      mocks.state.tabsByWorktree = { 'wt-1': [makeTab('web-terminal-tab-1', 'wt-1')] }
      mocks.state.terminalLayoutsByTabId = {
        'web-terminal-tab-1': makeLeafLayout('leaf-1', 'remote:env-build:term_1')
      }
    })
    mocks.activateTerminalTabOnOwner.mockReturnValue(Promise.resolve(true))

    const revealed = await revealTerminalOnDesktopHost({
      environmentId: 'env-build',
      worktreeId: 'wt-1',
      tabId: 'tab-1',
      leafId: 'leaf-1'
    })
    expect(revealed).toBe(true)
    expect(mocks.activateTabAndFocusPane).toHaveBeenCalledWith('web-terminal-tab-1', 'leaf-1', {
      flashFocusedPane: true
    })
  })

  it('returns false when a captured leaf is no longer in its captured tab so callers can retry by handle', async () => {
    mocks.state.tabsByWorktree = { 'wt-1': [makeTab('tab-1', 'wt-1')] }
    mocks.state.terminalLayoutsByTabId = {
      'tab-1': makeLeafLayout('leaf-other', 'term_other')
    }

    expect(checkLocalDesktopTerminalTarget(mocks.state, 'wt-1', 'tab-1', 'leaf-moved')).toBe(
      'leaf-missing'
    )

    const revealed = await revealTerminalOnDesktopHost({
      environmentId: null,
      worktreeId: 'wt-1',
      tabId: 'tab-1',
      leafId: 'leaf-moved'
    })
    expect(revealed).toBe(false)
    expect(mocks.activateTabAndFocusPane).not.toHaveBeenCalled()
  })

  it('only falls back to local when an unmatched selector identifies this computer', async () => {
    mocks.state.tabsByWorktree = {
      'wt-local': [makeTab('tab-local', 'wt-local', 'term_shared_name')]
    }
    mocks.state.terminalLayoutsByTabId = {
      'tab-local': makeLeafLayout('leaf-local', 'term_shared_name')
    }

    const unknownResult = await openDesktopTerminalLink(
      { environment: 'Unpaired Box', handle: 'term_shared_name' },
      null
    )
    expect(unknownResult).toBe(false)
    expect(mocks.activateTabAndFocusPane).not.toHaveBeenCalled()
    expect(mocks.toastInfo).toHaveBeenCalledWith(expect.stringContaining('Unpaired Box'))

    expect(
      matchesLocalDesktopHostIdentity('studio mac', {
        runtimeId: 'rt-local-mac',
        machineName: 'Studio Mac',
        installationId: 'install-local-mac'
      })
    ).toBe(true)

    const localResult = await openDesktopTerminalLink(
      { environment: 'Studio Mac', handle: 'term_shared_name' },
      null
    )
    expect(localResult).toBe(true)
    expect(mocks.activateTabAndFocusPane).toHaveBeenCalledWith('tab-local', 'leaf-local', {
      flashFocusedPane: true
    })
  })
})
