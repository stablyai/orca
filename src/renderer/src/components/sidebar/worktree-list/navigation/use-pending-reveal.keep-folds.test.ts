// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { PROJECTS_SECTION_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { Worktree } from '#shared/worktree/types'
import { registerTerminalUiRoutingIpcBridge } from '@/app-shell/ipc-events/terminal/terminal-ui-routing-ipc-bridge'
import { VIRTUALIZED_SCROLL_ANCHOR_RECORD_EVENT } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store'
import type { PendingSidebarWorktreeReveal } from '@/store/slices/ui/ui-slice-contract-core'
let workspaceOwnerSection: 'projects' | 'bots' = 'projects'

vi.mock('../../sidebar-reveal-target-state', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    readSidebarWorkspaceOwner: () =>
      workspaceOwnerSection === 'bots'
        ? { section: 'bots', entryKey: 'bot:local:bot-1', worker: null }
        : { section: 'projects' }
  }
})
import type { RenderRow } from '../listing/render-row'
import type { PendingSidebarRevealArgs } from './pending-reveal-inputs'
import { usePendingSidebarReveal } from './use-pending-reveal'

const WT = 'repo-1::/tmp/repo'

const sampleWorktree: Worktree = {
  id: WT,
  repoId: 'repo-1',
  path: '/tmp/repo',
  head: 'abc',
  branch: 'refs/heads/main',
  isBare: false,
  isMainWorktree: true,
  displayName: 'main',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  hostId: LOCAL_EXECUTION_HOST_ID
}

const sampleChatTab: Tab = {
  id: 'structured-agent-session-sess-1',
  entityId: 'structured-agent-session-sess-1',
  groupId: 'group-1',
  worktreeId: WT,
  contentType: 'agent-session',
  label: 'Chat',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 0
}

const sampleRenderRows: RenderRow[] = [
  {
    type: 'item',
    rowKey: `worktree:${WT}`,
    sectionKey: 'repo:repo-1',
    worktree: sampleWorktree
  } as unknown as RenderRow
]

function makeArgs(
  pendingRevealWorktree: PendingSidebarWorktreeReveal | null,
  overrides: Partial<PendingSidebarRevealArgs> = {}
): PendingSidebarRevealArgs & { selectedWorktreeIds: ReadonlySet<string> } {
  return {
    visible: false,
    occurrencePlan: {
      occurrences: [],
      byWorktreeKey: new Map(),
      preferredByIdentity: new Map()
    } as unknown as PendingSidebarRevealArgs['occurrencePlan'],
    pendingRevealWorktree,
    pendingRevealSidebarRow: null,
    clearPendingRevealWorktreeId: vi.fn((expected) =>
      useAppStore.getState().clearPendingRevealWorktreeId(expected)
    ),
    clearPendingRevealSidebarRow: vi.fn(),
    agentSendTargetWorktreeId: null,
    renderRows: sampleRenderRows,
    virtualizer: null,
    scrollRef: { current: null },
    worktrees: [sampleWorktree],
    folderWorkspaces: [],
    repoMap: new Map(),
    worktreeMap: new Map([[WT, sampleWorktree]]),
    worktreeLineageById: {},
    collapsedGroups: new Set([PROJECTS_SECTION_GROUP_KEY]),
    toggleGroup: vi.fn(),
    groupBy: 'repo',
    pinnedDisplayPolicy: 'single-location',
    defaultHostId: LOCAL_EXECUTION_HOST_ID,
    prCache: null,
    workspaceStatuses: [],
    settings: useAppStore.getState().settings,
    projectGroups: [],
    flashRevealedRow: vi.fn(),
    markRevealScroll: vi.fn(),
    schedulePendingRevealFrame: (cb) => cb(0),
    cancelPendingRevealFrames: vi.fn(),
    selectedWorktreeIds: new Set(),
    ...overrides
  }
}

describe('notification keepFolds with folded Projects section', () => {
  const initialState = useAppStore.getState()
  const unsubs: (() => void)[] = []
  let focusEditorTabHandler:
    | ((data: {
        tabId: string
        worktreeId: string
        userInitiated?: boolean
        keepFolds?: boolean
      }) => void)
    | undefined

  beforeEach(() => {
    vi.clearAllMocks()
    unsubs.length = 0
    focusEditorTabHandler = undefined
    workspaceOwnerSection = 'projects'
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        gh: {},
        ui: {
          onSplitTerminal: () => () => {},
          onRenameTerminal: () => () => {},
          onFocusTerminal: () => () => {},
          onFocusEditorTab: (cb: typeof focusEditorTabHandler) => {
            focusEditorTabHandler = cb
            return () => {}
          }
        }
      }
    })
    useAppStore.setState({
      ...initialState,
      repos: [
        {
          id: 'repo-1',
          path: '/tmp/repo',
          displayName: 'repo',
          badgeColor: '#000',
          addedAt: 0
        }
      ],
      worktreesByRepo: { 'repo-1': [sampleWorktree] },
      unifiedTabsByWorktree: { [WT]: [sampleChatTab] },
      pendingRevealWorktree: null
    })
    registerTerminalUiRoutingIpcBridge(unsubs)
  })

  afterEach(() => {
    cleanup()
    for (const unsub of unsubs) {
      unsub()
    }
    workspaceOwnerSection = 'projects'
    useAppStore.setState(initialState)
  })

  it('keeps Projects folded across both focus IPC and a trailing async worktree activation with keepFolds', () => {
    const toggleGroup = vi.fn()
    const scrollEl = document.createElement('div')
    const anchorSpy = vi.fn()
    scrollEl.addEventListener(VIRTUALIZED_SCROLL_ANCHOR_RECORD_EVENT, anchorSpy)

    const { rerender } = renderHook(
      ({ pending }: { pending: PendingSidebarWorktreeReveal | null }) =>
        usePendingSidebarReveal(
          makeArgs(pending, { toggleGroup, scrollRef: { current: scrollEl } })
        ),
      { initialProps: { pending: null as PendingSidebarWorktreeReveal | null } }
    )

    // 1. Focus IPC from notification click arrives first and sets keepFolds: true.
    act(() => {
      focusEditorTabHandler?.({
        tabId: sampleChatTab.id,
        worktreeId: WT,
        userInitiated: true,
        keepFolds: true
      })
    })
    const focusRequest = useAppStore.getState().pendingRevealWorktree
    expect(focusRequest).toMatchObject({ worktreeId: WT, keepFolds: true })
    rerender({ pending: focusRequest })
    expect(toggleGroup).not.toHaveBeenCalled()
    expect(useAppStore.getState().pendingRevealWorktree).toBeNull()

    // 2. Trailing async activation from ui:activateWorktree (with keepFolds only) finishes later.
    act(() => {
      activateAndRevealWorktree(WT, { keepFolds: true })
    })
    const trailingRequest = useAppStore.getState().pendingRevealWorktree
    expect(trailingRequest).toMatchObject({ worktreeId: WT, keepFolds: true })
    rerender({ pending: trailingRequest })

    expect(toggleGroup).not.toHaveBeenCalled()
    expect(anchorSpy).not.toHaveBeenCalled()
    expect(useAppStore.getState().pendingRevealWorktree).toBeNull()
  })

  it('leaves Bots-owned keepFolds reveals for Bots to consume without unfolding Projects', () => {
    workspaceOwnerSection = 'bots'
    const request: PendingSidebarWorktreeReveal = {
      worktreeId: WT,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      behavior: 'auto',
      keepFolds: true
    }
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: WT,
      activeWorkspaceKey: null,
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      pendingRevealWorktree: request
    })
    const args = makeArgs(request)

    renderHook(() => usePendingSidebarReveal(args))

    expect(args.toggleGroup).not.toHaveBeenCalled()
    expect(args.clearPendingRevealWorktreeId).not.toHaveBeenCalled()
    expect(useAppStore.getState().pendingRevealWorktree).toBe(request)
  })

  it('does not discard keepFolds reveals when Projects is actually visible despite a stale fold key, and still unfolds Projects when keepFolds is absent', () => {
    const staleFoldRequest: PendingSidebarWorktreeReveal = {
      worktreeId: WT,
      behavior: 'auto',
      keepFolds: true
    }
    useAppStore.setState({ pendingRevealWorktree: staleFoldRequest })
    const visibleArgs = makeArgs(staleFoldRequest, { visible: true, virtualizer: null })
    renderHook(() => usePendingSidebarReveal(visibleArgs))
    expect(visibleArgs.toggleGroup).not.toHaveBeenCalled()
    expect(visibleArgs.clearPendingRevealWorktreeId).not.toHaveBeenCalled()

    cleanup()
    const explicitRequest: PendingSidebarWorktreeReveal = {
      worktreeId: WT,
      behavior: 'auto'
    }
    useAppStore.setState({ pendingRevealWorktree: explicitRequest })
    const foldedArgs = makeArgs(explicitRequest, { visible: false })
    renderHook(() => usePendingSidebarReveal(foldedArgs))
    expect(foldedArgs.toggleGroup).toHaveBeenCalledWith(PROJECTS_SECTION_GROUP_KEY)
  })
})
