// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '../../../../../../../shared/execution-host/execution-host'
import type { RuntimeHostConnectionState } from '../../../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import type { Tab } from '../../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../../../shared/workspace-layout/terminal-tab-types'

const ROOT_ID = '11111111-1111-4111-8111-111111111111'
const PREDECESSOR_ID = '22222222-2222-4222-8222-222222222222'
const SUCCESSOR_ID = '33333333-3333-4333-8333-333333333333'
const WORKTREE_ID = 'repo-1::/ws'
const ENV_ID = 'env-remote-1'

type Listener = () => void
type ConnectionListener = (state: RuntimeHostConnectionState) => void

const mockState: {
  workspaceSessionReady: boolean
  tabsByWorktree: Record<string, TerminalTab[]>
  unifiedTabsByWorktree: Record<string, Tab[]>
  terminalLayoutsByTabId: Record<string, unknown>
  ptyIdsByTabId: Record<string, string[]>
  settings: { tabAutoGenerateTitle?: boolean }
} = {
  workspaceSessionReady: true,
  tabsByWorktree: {},
  unifiedTabsByWorktree: {},
  terminalLayoutsByTabId: {},
  ptyIdsByTabId: {},
  settings: {}
}

const storeListeners = new Set<Listener>()
function setMockState(patch: Partial<typeof mockState>): void {
  Object.assign(mockState, patch)
  for (const listener of storeListeners) {
    listener()
  }
}

const connectionListeners = new Map<string, Set<ConnectionListener>>()
const connectionStates = new Map<string, RuntimeHostConnectionState>()
function emitConnectionState(envId: string, state: RuntimeHostConnectionState): void {
  connectionStates.set(envId, state)
  for (const listener of connectionListeners.get(envId) ?? []) {
    listener(state)
  }
}

const resolveOrcaSessionIdMock = vi.fn()
const activateAndRevealWorkspaceMock = vi.fn((..._args: unknown[]) => true)
const activateTabAndFocusPaneMock = vi.fn()
const activateTerminalTabOnOwnerMock = vi.fn()
const closeTerminalTabMock = vi.fn()

vi.mock('@/store', () => {
  const React = require('react')
  const useAppStore = <T,>(selector: (state: typeof mockState) => T): T =>
    React.useSyncExternalStore(
      (listener: Listener) => {
        storeListeners.add(listener)
        return () => storeListeners.delete(listener)
      },
      () => selector(mockState),
      () => selector(mockState)
    )
  useAppStore.getState = () => mockState
  return { useAppStore }
})

vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  subscribeRuntimeHostConnectionState: (envId: string, listener: ConnectionListener) => {
    let set = connectionListeners.get(envId)
    if (!set) {
      set = new Set()
      connectionListeners.set(envId, set)
    }
    set.add(listener)
    listener(connectionStates.get(envId) ?? 'disconnected')
    return () => {
      set?.delete(listener)
    }
  }
}))

vi.mock('@/runtime/native-chat/orchestration/structured-session-orca-session-id', () => ({
  resolveStructuredSessionOrcaSessionId: (...args: unknown[]) => resolveOrcaSessionIdMock(...args)
}))

vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorkspace: (...args: unknown[]) => activateAndRevealWorkspaceMock(...args)
}))

vi.mock('@/lib/workspace/tabs/activate-tab-and-focus-pane', () => ({
  activateTabAndFocusPane: (...args: unknown[]) => activateTabAndFocusPaneMock(...args)
}))

vi.mock('@/lib/workspace/tabs/terminal-tab-owner-activation', () => ({
  activateTerminalTabOnOwner: (...args: unknown[]) => activateTerminalTabOnOwnerMock(...args)
}))

vi.mock('@/components/terminal/tab-lifecycle/terminal-tab-actions', () => ({
  closeTerminalTab: (...args: unknown[]) => closeTerminalTabMock(...args)
}))

vi.mock('@/runtime/native-chat/naming/structured-conversation-name', () => ({
  useStructuredChatTabNaming: () => ({ name: null })
}))

vi.mock('@/runtime/native-chat/session-ownership/structured-agent-session-owner', () => ({
  structuredAgentSessionTargetForTab: (_state: unknown, tab: Tab) =>
    tab.executionHostId === `runtime:${ENV_ID}`
      ? { kind: 'environment' as const, environmentId: ENV_ID }
      : { kind: 'local' as const }
}))

import {
  LINEAGE_LOOKUP_BASE_RETRY_MS,
  LINEAGE_LOOKUP_MAX_RETRY_MS,
  resetSessionLineageAliasesForTests
} from './session-lineage-lookup'
import {
  closeSessionBoundTerminal,
  openSessionBoundTerminal,
  useSessionBoundTerminals,
  type SessionBoundTerminal
} from './session-bound-terminals'
import {
  useTerminalParentSessionLink,
  type TerminalParentSessionLink
} from '../../../../tab-bar/terminal-tabs/terminal-parent-session-link'

function makeBoundTerminalTab(): TerminalTab {
  return {
    id: 'term-tab-1',
    ptyId: 'pty-1',
    worktreeId: WORKTREE_ID,
    title: 'Watcher',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    parentSessionId: ROOT_ID,
    parentSessionTitle: 'Root Chat'
  }
}

function makeChatTab(sessionId: string, executionHostId?: ExecutionHostId): Tab {
  return {
    id: `chat-tab-${sessionId}`,
    entityId: sessionId,
    groupId: 'group-1',
    contentType: 'agent-session',
    worktreeId: WORKTREE_ID,
    label: `Chat ${sessionId.slice(0, 4)}`,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    ...(executionHostId ? { executionHostId } : {})
  }
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('session lineage lookup recovery and /clear alias refresh', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetSessionLineageAliasesForTests()
    resolveOrcaSessionIdMock.mockReset()
    activateAndRevealWorkspaceMock.mockClear()
    activateTabAndFocusPaneMock.mockClear()
    activateTerminalTabOnOwnerMock.mockClear()
    closeTerminalTabMock.mockClear()
    connectionListeners.clear()
    connectionStates.clear()
    setMockState({
      workspaceSessionReady: true,
      tabsByWorktree: { [WORKTREE_ID]: [makeBoundTerminalTab()] },
      unifiedTabsByWorktree: {},
      terminalLayoutsByTabId: {},
      ptyIdsByTabId: { 'term-tab-1': ['pty-1'] },
      settings: {}
    })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('recovers past the 4-failure boundary with capped backoff and immediately on runtime reconnect', async () => {
    connectionStates.set(ENV_ID, 'disconnected')
    let calls = 0
    resolveOrcaSessionIdMock.mockImplementation(async () => {
      calls += 1
      if (calls <= 5) {
        throw new Error('runtime offline')
      }
      return `orca_session_id:${ROOT_ID}`
    })

    let latest: readonly SessionBoundTerminal[] = []
    function Harness() {
      latest = useSessionBoundTerminals(SUCCESSOR_ID, {
        kind: 'environment',
        environmentId: ENV_ID
      })
      return null
    }

    render(<Harness />)
    await flushMicrotasks()
    expect(calls).toBe(1)
    expect(latest).toHaveLength(0)

    // Fail 4 retries (attempts 2..5) using exponential delays: 1.5s, 3s, 6s, 12s.
    for (const delay of [
      LINEAGE_LOOKUP_BASE_RETRY_MS,
      LINEAGE_LOOKUP_BASE_RETRY_MS * 2,
      LINEAGE_LOOKUP_BASE_RETRY_MS * 4,
      LINEAGE_LOOKUP_BASE_RETRY_MS * 8
    ]) {
      await act(async () => {
        vi.advanceTimersByTime(delay)
      })
      await flushMicrotasks()
    }
    expect(calls).toBe(5)
    expect(latest).toHaveLength(0)

    // Before the 24s timer fires, remote host reconnect triggers an immediate 6th attempt and recovers.
    await act(async () => {
      emitConnectionState(ENV_ID, 'connected')
    })
    await flushMicrotasks()
    expect(calls).toBe(6)
    expect(latest).toHaveLength(1)
    expect(latest[0]?.tabId).toBe('term-tab-1')
  })

  it('reruns TabBar parent discovery when /clear replaces a chat with the same tab count and cancels stale lookups', async () => {
    let resolvePredecessor!: (value: string) => void
    resolveOrcaSessionIdMock.mockImplementation((_target: unknown, sessionId: string) => {
      if (sessionId === PREDECESSOR_ID) {
        return new Promise<string>((resolve) => {
          resolvePredecessor = resolve
        })
      }
      if (sessionId === SUCCESSOR_ID) {
        return Promise.resolve(`orca_session_id:${ROOT_ID}`)
      }
      return Promise.resolve(null)
    })

    setMockState({
      unifiedTabsByWorktree: { [WORKTREE_ID]: [makeChatTab(PREDECESSOR_ID)] }
    })

    let latestLink: TerminalParentSessionLink | undefined
    function Harness() {
      latestLink = useTerminalParentSessionLink(WORKTREE_ID, ROOT_ID, 'Root Chat')
      return null
    }

    render(<Harness />)
    await flushMicrotasks()
    expect(latestLink?.canJump).toBe(false)

    // Replace predecessor with successor (/clear keeps open chat tab count unchanged at 1).
    await act(async () => {
      setMockState({
        unifiedTabsByWorktree: { [WORKTREE_ID]: [makeChatTab(SUCCESSOR_ID)] }
      })
    })
    await flushMicrotasks()

    // Late resolution of the cancelled predecessor lookup must not overwrite the successor alias.
    await act(async () => {
      resolvePredecessor(`orca_session_id:${ROOT_ID}`)
      await Promise.resolve()
    })
    await flushMicrotasks()

    expect(latestLink?.canJump).toBe(true)
    expect(resolveOrcaSessionIdMock).toHaveBeenCalledWith(expect.anything(), SUCCESSOR_ID)
  })

  it('retries failed TabBar lineage discovery on capped backoff and stops after unmount', async () => {
    connectionStates.set(ENV_ID, 'disconnected')
    let calls = 0
    resolveOrcaSessionIdMock.mockImplementation(async () => {
      calls += 1
      if (calls <= 2) {
        throw new Error('temporary rpc failure')
      }
      return `orca_session_id:${ROOT_ID}`
    })

    setMockState({
      unifiedTabsByWorktree: {
        [WORKTREE_ID]: [makeChatTab(SUCCESSOR_ID, `runtime:${ENV_ID}`)]
      }
    })

    let latestLink: TerminalParentSessionLink | undefined
    function Harness() {
      latestLink = useTerminalParentSessionLink(WORKTREE_ID, ROOT_ID, 'Root Chat')
      return null
    }

    const { unmount } = render(<Harness />)
    await flushMicrotasks()
    expect(calls).toBe(1)
    expect(latestLink?.canJump).toBe(false)

    await act(async () => {
      vi.advanceTimersByTime(LINEAGE_LOOKUP_BASE_RETRY_MS)
    })
    await flushMicrotasks()
    expect(calls).toBe(2)
    expect(latestLink?.canJump).toBe(false)

    await act(async () => {
      vi.advanceTimersByTime(LINEAGE_LOOKUP_BASE_RETRY_MS * 2)
    })
    await flushMicrotasks()
    expect(calls).toBe(3)
    expect(latestLink?.canJump).toBe(true)

    // Verify unmount cancels any active listeners cleanly.
    unmount()
    const callsAfterUnmount = calls
    await act(async () => {
      emitConnectionState(ENV_ID, 'connected')
      vi.advanceTimersByTime(LINEAGE_LOOKUP_MAX_RETRY_MS * 2)
    })
    expect(calls).toBe(callsAfterUnmount)
  })

  it('resolves a live leaf when opening a terminal whose captured leaf was closed and routes Stop through guarded closeTerminalTab', () => {
    setMockState({
      tabsByWorktree: {
        [WORKTREE_ID]: [
          makeBoundTerminalTab(),
          { ...makeBoundTerminalTab(), id: 'term-tab-pinned', isPinned: true }
        ]
      },
      terminalLayoutsByTabId: {
        'term-tab-1': {
          root: { type: 'leaf', leafId: 'leaf-live' },
          activeLeafId: 'leaf-live'
        }
      }
    })

    openSessionBoundTerminal({
      tabId: 'term-tab-1',
      worktreeId: WORKTREE_ID,
      leafId: 'leaf-removed'
    })
    expect(activateTabAndFocusPaneMock).toHaveBeenCalledWith(
      'term-tab-1',
      'leaf-live',
      expect.objectContaining({ flashFocusedPane: true })
    )
    expect(activateTerminalTabOnOwnerMock).toHaveBeenCalledWith(
      WORKTREE_ID,
      'term-tab-1',
      'leaf-live',
      undefined
    )

    closeSessionBoundTerminal('term-tab-pinned')
    expect(closeTerminalTabMock).not.toHaveBeenCalled()

    closeSessionBoundTerminal('term-tab-1')
    expect(closeTerminalTabMock).toHaveBeenCalledWith('term-tab-1', {
      reason: 'user',
      rejectPinned: true
    })
  })
})
