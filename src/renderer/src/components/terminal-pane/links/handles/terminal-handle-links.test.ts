import { describe, expect, it, vi } from 'vitest'

import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { AppState } from '@/store/types'
import {
  findTerminalHandleTarget,
  focusFoundTerminalHandle,
  type TerminalHandleFocusState
} from './terminal-handle-links'

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({}) } }))
vi.mock('@/lib/workspace/activation/workspace-surface-reveal', async (importOriginal) => {
  // Keep the real reveal so the host selection it writes stays observable.
  const actual =
    await importOriginal<typeof import('@/lib/workspace/activation/workspace-surface-reveal')>()
  return {
    ...actual,
    revealFloatingWorkspacePanel: () => {}
  }
})
vi.mock('@/lib/workspace/tabs/activate-tab-and-focus-pane', () => ({
  activateTabAndFocusPane: () => {}
}))
vi.mock('@/components/terminal-pane/input/focus/focus-terminal-tab-surface', () => ({
  focusTerminalTabSurface: () => {}
}))

const WORKSPACE_ID = 'repo::/work/ws'
const LOCAL_HANDLE = 'term_local'
const REMOTE_HANDLE = 'term_remote'
const OTHER_REMOTE_HANDLE = 'term_remote_b'

function stateWithTerminals(): TerminalHandleFocusState {
  return {
    tabsByWorktree: {
      [WORKSPACE_ID]: [
        { id: 'tab-local' } as never,
        { id: 'tab-remote' } as never,
        { id: 'tab-remote-b' } as never
      ]
    },
    ptyIdsByTabId: {
      'tab-local': [LOCAL_HANDLE],
      'tab-remote': [toRemoteRuntimePtyId(REMOTE_HANDLE, 'env-b')],
      'tab-remote-b': [toRemoteRuntimePtyId(OTHER_REMOTE_HANDLE, 'env-c')]
    },
    terminalLayoutsByTabId: {
      'tab-local': {
        root: { type: 'leaf', leafId: 'leaf-local' },
        activeLeafId: 'leaf-local',
        expandedLeafId: null,
        ptyIdsByLeafId: { 'leaf-local': LOCAL_HANDLE }
      },
      'tab-remote': {
        root: { type: 'leaf', leafId: 'leaf-remote' },
        activeLeafId: 'leaf-remote',
        expandedLeafId: null,
        ptyIdsByLeafId: { 'leaf-remote': toRemoteRuntimePtyId(REMOTE_HANDLE, 'env-b') }
      },
      'tab-remote-b': {
        root: { type: 'leaf', leafId: 'leaf-remote-b' },
        activeLeafId: 'leaf-remote-b',
        expandedLeafId: null,
        ptyIdsByLeafId: {
          'leaf-remote-b': toRemoteRuntimePtyId(OTHER_REMOTE_HANDLE, 'env-c')
        }
      }
    }
  } as unknown as TerminalHandleFocusState
}

describe('findTerminalHandleTarget', () => {
  it('finds a terminal on another environment when no environment is given', () => {
    const target = findTerminalHandleTarget(REMOTE_HANDLE, stateWithTerminals())

    expect(target).toEqual({
      worktreeId: WORKSPACE_ID,
      tabId: 'tab-remote',
      leafId: 'leaf-remote',
      runtimeEnvironmentId: 'env-b'
    })
  })

  it('reports the environment of each matched terminal', () => {
    const state = stateWithTerminals()

    expect(findTerminalHandleTarget(LOCAL_HANDLE, state)?.runtimeEnvironmentId).toBeNull()
    expect(findTerminalHandleTarget(OTHER_REMOTE_HANDLE, state)?.runtimeEnvironmentId).toBe('env-c')
  })

  it('keeps the source environment filter when one is given', () => {
    const state = stateWithTerminals()

    expect(findTerminalHandleTarget(REMOTE_HANDLE, state, 'env-b')?.tabId).toBe('tab-remote')
    expect(findTerminalHandleTarget(REMOTE_HANDLE, state, 'env-c')).toBeNull()
    expect(findTerminalHandleTarget(OTHER_REMOTE_HANDLE, state, 'env-b')).toBeNull()
  })

  it('ignores a bare local handle when the source pane is remote', () => {
    expect(findTerminalHandleTarget(LOCAL_HANDLE, stateWithTerminals(), 'env-b')).toBeNull()
  })
})

describe('focusFoundTerminalHandle', () => {
  function selectingStore(active?: { worktreeId: string; executionHostId: string }): {
    store: AppState
    selections: { worktreeId: string; executionHostId?: string }[]
    events: string[]
  } {
    const selections: { worktreeId: string; executionHostId?: string }[] = []
    const events: string[] = []
    const store = {
      ...stateWithTerminals(),
      ...(active ? { activeWorktreeId: active.worktreeId } : {}),
      ...(active ? { activeWorkspaceExecutionHostId: active.executionHostId } : {}),
      setActiveWorktree: (
        worktreeId: string,
        executionHostId?: string,
        _options?: { createdTabIds?: readonly string[] }
      ) => {
        selections.push({ worktreeId, ...(executionHostId ? { executionHostId } : {}) })
        events.push(`select:${worktreeId}@${executionHostId ?? 'none'}`)
        store.activeWorktreeId = worktreeId
        store.activeWorkspaceExecutionHostId = (executionHostId ?? null) as never
      },
      markWorktreeVisited: (worktreeId: string) => {
        // Record the store's selection at stamp time: a stamp moved before the host switch would
        // still read `local` here, which is the regression this test exists to catch.
        events.push(`stamp:${worktreeId}@${String(store.activeWorkspaceExecutionHostId ?? 'none')}`)
      },
      recordWorktreeVisit: (worktreeId: string) => {
        events.push(`visit:${worktreeId}`)
      },
      revealWorktreeInSidebar: () => {},
      isNavigatingHistory: false,
      setActiveTabType: () => {},
      setActiveTab: () => {},
      setActiveView: () => {},
      setActiveFile: () => {},
      settings: {},
      updateSettings: () => {},
      floatingWorkspacePanelOpen: false,
      setActiveWorktreePlaceholder: undefined
    } as unknown as AppState
    return { store, selections, events }
  }

  it('selects the environment that owns the target terminal', () => {
    const { store, selections } = selectingStore()

    // The unfiltered first attempt from a local pane must find a remote terminal and select its host.
    expect(focusFoundTerminalHandle(store, REMOTE_HANDLE)).toBe(true)
    expect(selections).toEqual([{ worktreeId: WORKSPACE_ID, executionHostId: 'runtime:env-b' }])
  })

  it('switches to the target host before the reveal records the visit', () => {
    // Same workspace id selected on the local host; the linked terminal lives on env-b.
    const { store, events } = selectingStore({
      worktreeId: WORKSPACE_ID,
      executionHostId: 'local'
    })

    expect(focusFoundTerminalHandle(store, REMOTE_HANDLE)).toBe(true)
    // The visit must be stamped against the host being opened, so the select precedes both the
    // recency stamp and the history entry, and the stamp sees that host, not the source pane's.
    expect(events).toEqual([
      'select:repo::/work/ws@runtime:env-b',
      'stamp:repo::/work/ws@runtime:env-b',
      'visit:repo::/work/ws'
    ])
  })

  it('selects a local terminal from a remote source pane', () => {
    const { store, selections } = selectingStore()

    expect(focusFoundTerminalHandle(store, LOCAL_HANDLE)).toBe(true)
    expect(selections).toEqual([{ worktreeId: WORKSPACE_ID, executionHostId: 'local' }])
  })

  it('keeps local selection for a local target', () => {
    const { store, selections } = selectingStore()

    expect(focusFoundTerminalHandle(store, LOCAL_HANDLE, null)).toBe(true)
    expect(selections).toEqual([{ worktreeId: WORKSPACE_ID, executionHostId: 'local' }])
  })

  it('does nothing when the handle names no terminal', () => {
    const { store, selections } = selectingStore()

    expect(focusFoundTerminalHandle(store, 'term_missing', null)).toBe(false)
    expect(selections).toEqual([])
  })
})

describe('findTerminalHandleTarget for owner-less remote ids', () => {
  it('never matches a legacy remote id as the local host in the unrestricted pass', () => {
    const state = stateWithTerminals()
    const ownerlessHandle = 'term_ownerless'
    state.ptyIdsByTabId = {
      ...state.ptyIdsByTabId,
      'tab-local': [`remote:${ownerlessHandle}`]
    }

    expect(findTerminalHandleTarget(ownerlessHandle, state)).toBeNull()
  })

  it('still matches an owner-less remote id against its own source environment', () => {
    const state = stateWithTerminals()
    const ownerlessHandle = 'term_ownerless'
    state.ptyIdsByTabId = {
      ...state.ptyIdsByTabId,
      'tab-local': [`remote:${ownerlessHandle}@@`]
    }

    // `remote:handle` names no environment, so only an unrestricted caller can place it.
    expect(findTerminalHandleTarget(ownerlessHandle, state)).toBeNull()
  })
})
