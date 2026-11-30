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
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { ownedEditorFileId } from '../../../../shared/workspace-session/workspace-session-pane-ownership'
import { useTeammateViewMirror } from './teammate-view-mirror'
import { endTeammateView, viewTeammateWorkspace } from './teammate-view-owner'
import { setLocalRuntimeCapabilitiesForTests } from '../hosts/capabilities/local-runtime-capabilities'
import { SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import {
  buildWorkspaceSessionHostSnapshots,
  patchWorkspaceSessionByHost,
  type WorkspaceSessionHostSnapshot
} from '@/lib/workspace/persistence/workspace-session-host-persistence'
import type { WorkspaceSessionPatch } from '../../../../shared/workspace-session/workspace-session-state-types'
import { teammateViewOwner } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import { withTeammateViewGlobalsRouted } from '@/lib/workspace/persistence/workspace-session-view-routing'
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

/** What this window writes, per partition: a full save, and a patch of every field. */
async function windowWrites(): Promise<{
  sets: WorkspaceSessionHostSnapshot[]
  patches: [WorkspaceSessionPatch, ExecutionHostId | undefined][]
}> {
  const state = useAppStore.getState()
  const { snapshots } = buildWorkspaceSessionHostSnapshots(
    buildWorkspaceSessionPayload(state),
    state
  )
  const patches: [WorkspaceSessionPatch, ExecutionHostId | undefined][] = []
  const patch = vi.fn(async (arg: WorkspaceSessionPatch, hostId?: ExecutionHostId) => {
    patches.push([arg, hostId])
  })
  await patchWorkspaceSessionByHost(
    { get: vi.fn(), patch },
    buildWorkspaceSessionPatch(state, SESSION_RELEVANT_FIELDS),
    state
  ).written
  return { sets: structuredClone(snapshots), patches: structuredClone(patches) }
}

const NAMES_VIEW = /person(?::|%3A)|teammate-view(?::|%3A)/i

/** Opens the view and draws the teammate's frame; returns how to leave and what was drawn. */
async function openView(
  drawn: typeof frame = frame
): Promise<{ leave: () => void; unsubscribe: Mock }> {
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
  act(() => push?.({ ok: true, result: { type: 'snapshot', ...drawn } }))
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

afterEach(() => {
  setLocalRuntimeCapabilitiesForTests(null)
  vi.unstubAllGlobals()
})

describe('viewing a teammate workspace', () => {
  it('writes exactly what the owner alone would while open, after acting and after leaving', async () => {
    ownerWithATab()
    const ownerTabId = useAppStore.getState().tabsByWorktree[HOME]![0]!.id
    useAppStore.getState().markWorktreeVisited(HOME, 1000, LOCAL_EXECUTION_HOST_ID)
    // Owner has the same physical /home/notes.md open as the viewed teammate's workspace.
    useAppStore.setState((state) => ({
      openFiles: [
        ...state.openFiles,
        {
          id: '/home/notes.md',
          filePath: '/home/notes.md',
          relativePath: 'notes.md',
          worktreeId: HOME,
          language: 'markdown',
          mode: 'edit',
          isDirty: true
        }
      ],
      editorDrafts: { '/home/notes.md': 'OWNER UNSAVED EDITS' },
      markdownFrontmatterVisible: { '/home/notes.md': false },
      sleepingAgentSessionsByPaneKey: {
        [`${ownerTabId}:leaf-0`]: {
          paneKey: `${ownerTabId}:leaf-0`,
          tabId: ownerTabId,
          worktreeId: HOME,
          agent: 'claude',
          providerSession: { key: 'session_id', id: 'owner-session' },
          prompt: 'ship it',
          state: 'working',
          capturedAt: 1,
          updatedAt: 1
        }
      }
    }))
    // Not viewing, the routing hands the owner's save on as the same object.
    const ownPayload = buildWorkspaceSessionPayload(useAppStore.getState())
    expect(withTeammateViewGlobalsRouted(ownPayload, useAppStore.getState(), new Map())).toBe(
      ownPayload
    )
    const before = await windowWrites()
    // Precondition: owner's markdownFrontmatterVisible['/home/notes.md'] is actually persisted before viewing.
    expect(before.sets[0]?.state.markdownFrontmatterVisible).toEqual({ '/home/notes.md': false })
    const ownerDrafts = useAppStore.getState().editorDrafts
    // A legacy editor tab whose id is its path, as older hosts list them.
    const legacyFrame = {
      ...frame,
      tabs: frame.tabs.map((tab) =>
        tab.type === 'markdown' && tab.filePath ? { ...tab, id: tab.filePath } : tab
      )
    }
    const { leave, unsubscribe } = await openView(legacyFrame)

    // Act in the view: pick their file tab, leave an unsaved draft and frontmatter toggle in it,
    // and leave the marks a running agent, a visit and a close leave in this window's store.
    const file = useAppStore.getState().openFiles.find((entry) => entry.worktreeId === VIEW)
    const fileTab = useAppStore
      .getState()
      .unifiedTabsByWorktree[VIEW]?.find((tab) => tab.entityId === file?.id)
    expect(file && fileTab).toBeTruthy()
    expect(file!.id).toMatch(/person%3A/)
    useAppStore.getState().setEditorDraft(file!.id, 'unsaved')
    useAppStore.getState().markFileDirty(file!.id, true)
    useAppStore.getState().setMarkdownFrontmatterVisible(file!.id, false)
    const viewTabId = useAppStore.getState().tabsByWorktree[VIEW]![0]!.id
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
      ],
      sleepingAgentSessionsByPaneKey: {
        ...state.sleepingAgentSessionsByPaneKey,
        [`${viewTabId}:leaf-1`]: {
          paneKey: `${viewTabId}:leaf-1`,
          tabId: viewTabId,
          worktreeId: VIEW,
          agent: 'claude',
          providerSession: { key: 'session_id', id: 'mate-session' },
          prompt: 'fix it',
          state: 'working',
          capturedAt: 1,
          updatedAt: 1
        }
      },
      lastVisitedAtByWorktreeId: { ...state.lastVisitedAtByWorktreeId, [`local|${VIEW}`]: 5 },
      browserTabsByWorktree: { ...state.browserTabsByWorktree, [VIEW]: [] },
      groupsByWorktree: { ...state.groupsByWorktree },
      pairedTerminalTabCloseIntentsByEnvironment: {
        [teammateViewOwner(VIEW)]: [{ hostTabIds: [viewTabId], worktreeId: VIEW, closedAt: 1 }]
      }
    }))
    // Precondition: the store holds the view (including its URL-encoded owned editor file ID) in persisted fields.
    const rawPayload = buildWorkspaceSessionPayload(useAppStore.getState())
    expect(JSON.stringify(rawPayload)).toMatch(NAMES_VIEW)
    expect(rawPayload.markdownFrontmatterVisible?.[file!.id]).toBe(false)
    const viewing = await windowWrites()
    expect(JSON.stringify(viewing)).not.toMatch(NAMES_VIEW)
    expect(viewing).toEqual(before)

    leave()
    expect(unsubscribe).toHaveBeenCalledOnce()
    // The owner's own unsaved edit and frontmatter toggle for the shared path survive leaving.
    expect(useAppStore.getState().editorDrafts['/home/notes.md']).toBe(
      ownerDrafts['/home/notes.md']
    )
    expect(useAppStore.getState().markdownFrontmatterVisible['/home/notes.md']).toBe(false)
    expect(
      useAppStore.getState().workspaceDocHistory.filter((e) => e.docLocation.worktreeId === VIEW)
    ).toEqual([])
    expect(await windowWrites()).toEqual(before)
  })

  it('saves a non-Home return target and keeps a paired-server partition byte-identical while viewing', async () => {
    const PAIRED_HOST: ExecutionHostId = 'runtime:env-1'
    const REMOTE_REPO_ID = 'repo-remote'
    const REMOTE_WORKTREE_ID = 'repo-remote::/wt'
    const REMOTE_FILE_ID = ownedEditorFileId('/wt/README.md', REMOTE_WORKTREE_ID, 'env-1')
    useAppStore.setState(useAppStore.getInitialState(), true)
    useAppStore.setState({
      repos: [
        {
          id: REMOTE_REPO_ID,
          path: '/wt',
          displayName: 'Remote',
          badgeColor: '#000',
          addedAt: 1,
          executionHostId: PAIRED_HOST
        }
      ],
      worktreesByRepo: {
        [REMOTE_REPO_ID]: [
          {
            id: REMOTE_WORKTREE_ID,
            repoId: REMOTE_REPO_ID,
            path: '/wt',
            head: 'abc',
            branch: 'main',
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
            lastActivityAt: 1
          }
        ]
      },
      hydratedRuntimeSessionHostIds: [PAIRED_HOST]
    })
    useAppStore.getState().setActiveWorktree(REMOTE_WORKTREE_ID, PAIRED_HOST)
    const remoteTab = useAppStore.getState().createTab(REMOTE_WORKTREE_ID)
    useAppStore.setState((state) => ({
      activeRepoId: REMOTE_REPO_ID,
      openFiles: [
        ...state.openFiles,
        {
          id: REMOTE_FILE_ID,
          filePath: '/wt/README.md',
          relativePath: 'README.md',
          worktreeId: REMOTE_WORKTREE_ID,
          runtimeEnvironmentId: 'env-1',
          language: 'markdown',
          mode: 'edit',
          isDirty: false
        }
      ],
      markdownFrontmatterVisible: { [REMOTE_FILE_ID]: false }
    }))

    const before = await windowWrites()
    const pairedSetBefore = before.sets.find((entry) => entry.hostId === PAIRED_HOST)
    const pairedPatchBefore = before.patches.find(([, hostId]) => hostId === PAIRED_HOST)
    expect(pairedSetBefore).toBeDefined()
    expect(pairedPatchBefore).toBeDefined()

    const { leave } = await openView()
    const viewFile = useAppStore.getState().openFiles.find((entry) => entry.worktreeId === VIEW)
    expect(viewFile).toBeDefined()
    useAppStore.getState().setMarkdownFrontmatterVisible(viewFile!.id, false)

    const viewing = await windowWrites()
    expect(JSON.stringify(viewing)).not.toMatch(NAMES_VIEW)
    expect(viewing).toEqual(before)

    const localSet = viewing.sets.find((entry) => entry.hostId === undefined)?.state
    const localPatch = viewing.patches.find(
      ([, hostId]) => hostId === undefined || hostId === LOCAL_EXECUTION_HOST_ID
    )?.[0]
    for (const saved of [localSet, localPatch]) {
      expect(saved?.activeRepoId).toBe(REMOTE_REPO_ID)
      expect(saved?.activeWorktreeId).toBe(REMOTE_WORKTREE_ID)
      expect(saved?.activeWorkspaceKey).toBe(`worktree:${REMOTE_WORKTREE_ID}`)
      expect(saved?.activeWorkspaceExecutionHostId).toBe(PAIRED_HOST)
      expect(saved?.activeTabId).toBe(remoteTab.id)
    }

    // Paired-server partition is byte-identical while viewing and after leaving.
    const pairedSetViewing = viewing.sets.find((entry) => entry.hostId === PAIRED_HOST)
    const pairedPatchViewing = viewing.patches.find(([, hostId]) => hostId === PAIRED_HOST)
    expect(JSON.stringify(pairedSetViewing)).toBe(JSON.stringify(pairedSetBefore))
    expect(JSON.stringify(pairedPatchViewing)).toBe(JSON.stringify(pairedPatchBefore))

    leave()
    const afterLeave = await windowWrites()
    expect(afterLeave).toEqual(before)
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
