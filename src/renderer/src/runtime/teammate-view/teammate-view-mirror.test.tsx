// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { useAppStore } from '@/store/index'
import {
  buildWorkspaceSessionPayload,
  SESSION_RELEVANT_FIELDS
} from '@/lib/workspace/persistence/workspace-session'
import { buildWorkspaceSessionPatch } from '@/lib/workspace/persistence/workspace-session-patch'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { useTeammateViewMirror } from './teammate-view-mirror'
import { endTeammateView, viewTeammateWorkspace } from './teammate-view-owner'
import { setLocalRuntimeCapabilitiesForTests } from '../hosts/capabilities/local-runtime-capabilities'
import { SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { TEAMMATE_VIEW_SESSION_FIELDS } from '@/lib/workspace/persistence/workspace-session-teammate-views'
import { snapshotKillAllTerminalSurfaceIds } from '@/components/shared/kill-all-terminal-surfaces'
import { collectTerminalProviderSnapshotPtyIds } from '@/components/terminal/provider-snapshots/terminal-provider-snapshot-pty-inventory'
import { buildMobileSessionTabSnapshots } from '@/runtime/sync-runtime-graph/mobile-session-snapshots'
import { indexTerminalTabsByWorktree } from '@/runtime/sync-runtime-graph/graph-state'
import { getRuntimeLivenessTargetWorktrees } from '@/lib/agent-session/hibernation/agent-hibernation-host-evidence'
import { agentSenderAliasParts } from '@/runtime/native-chat/agent-senders/agent-sender-alias-projection'
import { ownWorkspaceKeys } from '@/lib/workspace/ownership/own-workspace-entries'
import { assessWindowCloseRunningWork } from '@/components/terminal/tab-lifecycle/window-close-running-work'

import type * as StatusFeed from '@/runtime/native-chat/status/structured-agent-session-status-feed'

let chatsRunning = false
vi.mock(
  '@/runtime/native-chat/status/structured-agent-session-status-feed',
  async (importOriginal) => {
    const original = await importOriginal<typeof StatusFeed>()
    return {
      ...original,
      // Every chat reads live and working once a test turns this on.
      getStructuredAgentSessionStatusFeed: (
        ...args: Parameters<typeof original.getStructuredAgentSessionStatusFeed>
      ) => {
        const feed = original.getStructuredAgentSessionStatusFeed(...args)
        return chatsRunning
          ? {
              ...feed,
              getSnapshot: () => ({ get: () => ({ status: 'working' }) }),
              getSessionObservation: () => 'live'
            }
          : feed
      }
    }
  }
)

const probedPtyIds: string[] = []
vi.mock('@/components/terminal/tab-lifecycle/pty-running-work-probe', () => ({
  probePtyRunningWork: async (ptyIds: readonly string[]) => {
    probedPtyIds.push(...ptyIds)
    return []
  }
}))

const HOME = 'folder:home-1'
const VIEW = personWorkspaceKey({
  folderWorkspaceId: 'home-1',
  botId: 'bot-1',
  accountId: 'acct-p'
})
const PTY = `${VIEW}@@serve-1`

// A teammate's frame as the host serves it to a watched read (trimmed from a real one).
const frame = {
  worktree: HOME,
  publicationEpoch: 'renderer:epoch-1',
  snapshotVersion: 3,
  activeGroupId: 'g-1',
  activeTabId: 'tab-1::leaf-1',
  activeTabType: 'terminal',
  tabGroups: [
    {
      id: 'g-1',
      activeTabId: 'tab-1',
      tabOrder: ['tab-1', 'doc-1', 'page-1', 'agent-session:chat-1']
    }
  ],
  tabs: [
    {
      type: 'terminal',
      id: 'tab-1::leaf-1',
      parentTabId: 'tab-1',
      leafId: 'leaf-1',
      title: 'Terminal 1',
      customTitle: null,
      ptyId: PTY,
      parentLayout: {
        root: { type: 'leaf', leafId: 'leaf-1' },
        activeLeafId: 'leaf-1',
        expandedLeafId: null,
        ptyIdsByLeafId: { 'leaf-1': PTY }
      },
      isActive: true,
      status: 'ready',
      terminal: 'term_handle-1'
    },
    {
      type: 'markdown',
      id: 'doc-1',
      title: 'notes.md',
      filePath: '/home/notes.md',
      relativePath: 'notes.md',
      language: 'markdown',
      mode: 'edit',
      isDirty: false,
      isActive: false,
      sourceFileId: 'doc-1',
      sourceFilePath: '/home/notes.md',
      sourceRelativePath: 'notes.md',
      documentVersion: 'v1'
    },
    {
      type: 'browser',
      id: 'page-1',
      title: 'Browser',
      browserWorkspaceId: 'page-1',
      browserPageId: 'page-1',
      browserProfileId: 'default',
      placement: {
        kind: 'client',
        browserHostClientId: 'client-1',
        browserHostGeneration: 1,
        pageHostGeneration: 1
      },
      url: 'https://example.com/',
      faviconUrl: null,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      isActive: false,
      clientHost: { deviceName: 'Laptop', offline: false }
    },
    {
      type: 'agent-session',
      id: 'agent-session:chat-1',
      sessionId: 'chat-1',
      title: 'Plan',
      agent: 'claude',
      isActive: false
    }
  ]
}

const BOT = {
  id: 'bot-1',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folderWorkspaceId: 'home-1',
  shareViewer: undefined
} as const

function ownerWithATab(): void {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.getState().setActiveWorktree(HOME, LOCAL_EXECUTION_HOST_ID)
  useAppStore.getState().createTab(HOME)
}

/** Every top-level record that still names one of these keys. */
function recordsNaming(keys: ReadonlySet<string>): string[] {
  return Object.entries(useAppStore.getState()).flatMap(([field, value]) =>
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).some((name) => keys.has(name))
      ? [field]
      : []
  )
}

/** Opens the view and draws the teammate's frame; returns how to leave and what was drawn. */
async function openView(): Promise<{ leave: () => void; unsubscribe: Mock }> {
  let push: ((response: unknown) => void) | null = null
  const unsubscribe = vi.fn()
  setLocalRuntimeCapabilitiesForTests([SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY])
  vi.stubGlobal('api', {
    ...window.api,
    runtime: {
      ...window.api?.runtime,
      subscribe: vi.fn(async (_request: unknown, onResponse: (response: unknown) => void) => {
        push = onResponse
        return { unsubscribe }
      })
    }
  })
  const { unmount } = renderHook(() => useTeammateViewMirror())
  act(() => viewTeammateWorkspace(BOT, 'acct-p', 'people-row'))
  await vi.waitFor(() => expect(push).not.toBeNull())
  act(() => push?.({ ok: true, result: { type: 'snapshot', ...frame } }))
  // Precondition: the view is the real active workspace and drew into this window's store.
  expect(useAppStore.getState().activeWorktreeId).toBe(VIEW)
  expect(useAppStore.getState().activeWorkspaceKey).toBe(VIEW)
  expect(useAppStore.getState().tabsByWorktree[VIEW]?.map((tab) => tab.ptyId)).toEqual([PTY])
  return {
    unsubscribe,
    leave: () => {
      act(() => endTeammateView(HOME, 'back'))
      unmount()
    }
  }
}

/** Every id the view put in the store: its key, its tabs and its files. */
function viewIds(): Set<string> {
  const state = useAppStore.getState()
  return new Set([
    VIEW,
    ...(state.tabsByWorktree[VIEW] ?? []).map((tab) => tab.id),
    ...(state.unifiedTabsByWorktree[VIEW] ?? []).flatMap((tab) => [tab.id, tab.entityId])
  ])
}

afterEach(() => {
  setLocalRuntimeCapabilitiesForTests(null)
  vi.unstubAllGlobals()
})

describe('viewing a teammate workspace', () => {
  it('classifies every saved session field for a view', () => {
    expect([...TEAMMATE_VIEW_SESSION_FIELDS].sort()).toEqual([...SESSION_RELEVANT_FIELDS].sort())
  })

  it('leaves the session this window saves unchanged while open, after acting and after leaving', async () => {
    ownerWithATab()
    const before = buildWorkspaceSessionPayload(useAppStore.getState())
    const beforePatch = buildWorkspaceSessionPatch(useAppStore.getState(), SESSION_RELEVANT_FIELDS)
    const { leave, unsubscribe } = await openView()

    // Act in the view: pick their file tab and leave an unsaved draft in it.
    const file = useAppStore.getState().openFiles.find((entry) => entry.worktreeId === VIEW)
    const fileTab = useAppStore
      .getState()
      .unifiedTabsByWorktree[VIEW]?.find((tab) => tab.entityId === file?.id)
    expect(file && fileTab).toBeTruthy()
    useAppStore.getState().setEditorDraft(file!.id, 'unsaved')
    useAppStore.getState().markFileDirty(file!.id, true)
    useAppStore.setState((state) => ({
      activeTabId: fileTab!.id,
      workspaceDocHistory: [
        ...state.workspaceDocHistory,
        {
          docLocation: { kind: 'workspace-doc', worktreeId: VIEW, filePath: '/home/notes.md' },
          title: 'notes.md',
          lastVisitedAt: 1,
          visitCount: 1
        }
      ]
    }))
    const drawn = viewIds()
    expect(buildWorkspaceSessionPayload(useAppStore.getState())).toEqual(before)
    expect(buildWorkspaceSessionPatch(useAppStore.getState(), SESSION_RELEVANT_FIELDS)).toEqual(
      beforePatch
    )

    leave()
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(recordsNaming(drawn)).toEqual([])
    expect(
      useAppStore.getState().workspaceDocHistory.filter((e) => e.docLocation.worktreeId === VIEW)
    ).toEqual([])
    expect(buildWorkspaceSessionPayload(useAppStore.getState())).toEqual(before)
  })

  it("keeps the view out of every walk over this window's own workspaces", async () => {
    ownerWithATab()
    const { leave } = await openView()
    const state = useAppStore.getState()
    const viewTabIds = new Set((state.tabsByWorktree[VIEW] ?? []).map((tab) => tab.id))

    expect(snapshotKillAllTerminalSurfaceIds(state).filter((id) => viewTabIds.has(id))).toEqual([])
    expect(collectTerminalProviderSnapshotPtyIds(state)).not.toContain(PTY)
    expect(
      buildMobileSessionTabSnapshots(state, false).map((snapshot) => snapshot.worktree)
    ).not.toContain(VIEW)
    expect(indexTerminalTabsByWorktree(state.tabsByWorktree).has(VIEW)).toBe(false)
    // Precondition: the view has terminal and chat buckets a walk could reach.
    expect(Object.keys(state.tabsByWorktree)).toContain(VIEW)
    expect(Object.keys(state.unifiedTabsByWorktree)).toContain(VIEW)
    // Every workspace taken as runtime, so only the walk itself can leave the view out.
    expect([
      ...getRuntimeLivenessTargetWorktrees(state, undefined, {
        kind: 'runtime',
        environmentId: 'env-1'
      }).keys()
    ]).toEqual([HOME])
    // One alias bucket per own workspace map entry, none for the view's.
    expect(agentSenderAliasParts(state)).toHaveLength(
      ownWorkspaceKeys(state.unifiedTabsByWorktree).length +
        ownWorkspaceKeys(state.tabsByWorktree).length
    )
    chatsRunning = true
    try {
      // Her chat is working, yet closing this window stops nothing of hers.
      expect(await assessWindowCloseRunningWork({ isQuitting: false })).toEqual({ kind: 'none' })
    } finally {
      chatsRunning = false
    }
    expect(probedPtyIds).not.toContain(PTY)
    leave()
  })

  it('places her chats on this computer, where her Home runs, not on a host named for the view', async () => {
    ownerWithATab()
    const { leave } = await openView()
    const chat = useAppStore
      .getState()
      .unifiedTabsByWorktree[VIEW]?.find((tab) => tab.contentType === 'agent-session')
    expect(chat?.executionHostId).toBe('local')
    leave()
  })

  it('restores the owner workspace and tab on Back, including after switching from teammate A to teammate B', async () => {
    ownerWithATab()
    const ownerTabId = useAppStore.getState().activeTabId
    const VIEW_B = personWorkspaceKey({
      folderWorkspaceId: 'home-1',
      botId: 'bot-1',
      accountId: 'acct-q'
    })
    const { leave } = await openView()

    // Switch directly from teammate A to teammate B: return target must remain HOME, not VIEW.
    act(() => viewTeammateWorkspace(BOT, 'acct-q', 'people-row'))
    expect(useAppStore.getState().activeWorktreeId).toBe(VIEW_B)
    expect(useAppStore.getState().teammateViewReturnTarget?.worktreeId).toBe(HOME)

    // Back from B lands on the owner's exact original workspace and tab.
    act(() => endTeammateView(VIEW_B, 'back'))
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
    expect(useAppStore.getState().activeWorkspaceKey).toBe(HOME)
    expect(useAppStore.getState().activeTabId).toBe(ownerTabId)
    expect(useAppStore.getState().teammateViewReturnTarget).toBeNull()
    leave()
  })

  it('never records a viewed teammate workspace in visit recency or navigation history', async () => {
    ownerWithATab()
    useAppStore.getState().markWorktreeVisited(HOME, 1000, LOCAL_EXECUTION_HOST_ID)
    useAppStore.getState().recordWorktreeVisit(HOME)
    const beforeRecency = { ...useAppStore.getState().lastVisitedAtByWorktreeId }
    const beforeHistory = [...useAppStore.getState().worktreeNavHistory]
    const { leave } = await openView()

    useAppStore.getState().markWorktreeVisited(VIEW, 2000, LOCAL_EXECUTION_HOST_ID)
    useAppStore.getState().seedActiveWorktreeLastVisitedIfMissing()
    useAppStore.getState().recordWorktreeVisit(VIEW)

    expect(useAppStore.getState().lastVisitedAtByWorktreeId).toEqual(beforeRecency)
    expect(useAppStore.getState().worktreeNavHistory).toEqual(beforeHistory)
    leave()
  })

  it('normalizes a persisted person: active workspace to its Home on hydration and loads old saved sessions cleanly', () => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    useAppStore.setState({
      folderWorkspaces: [
        {
          id: 'home-1',
          projectGroupId: 'group-1',
          name: 'Home',
          folderPath: '/tmp/home-1',
          createdAt: 1,
          updatedAt: 1,
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          linkedTask: null,
          comment: '',
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 1
        }
      ]
    })

    // Persisted person: activeWorktreeId normalizes to Home and restores Home's active tab.
    useAppStore.getState().hydrateWorkspaceSession({
      activeRepoId: null,
      activeWorktreeId: VIEW,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulates a persisted session on disk whose activeWorkspaceKey is a person: key.
      activeWorkspaceKey: VIEW as never,
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      activeTabId: 'teammate-tab-1',
      tabsByWorktree: {
        [HOME]: [
          {
            id: 'owner-tab-1',
            ptyId: null,
            worktreeId: HOME,
            title: 'Owner',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      activeTabIdByWorktree: { [HOME]: 'owner-tab-1' },
      terminalLayoutsByTabId: {}
    })
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
    expect(useAppStore.getState().activeWorkspaceKey).toBe(HOME)
    expect(useAppStore.getState().activeTabId).toBe('owner-tab-1')

    // Old saved session data (minimal legacy shape) still hydrates cleanly.
    useAppStore.getState().hydrateWorkspaceSession({
      activeRepoId: null,
      activeWorktreeId: HOME,
      activeTabId: 'owner-tab-1',
      tabsByWorktree: {
        [HOME]: [
          {
            id: 'owner-tab-1',
            ptyId: null,
            worktreeId: HOME,
            title: 'Owner',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      terminalLayoutsByTabId: {}
    })
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
    expect(useAppStore.getState().activeTabId).toBe('owner-tab-1')
  })
})
