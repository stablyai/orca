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
import { useTeammateViewMirror } from './teammate-view-mirror'
import { TEAMMATE_VIEW_SESSION_FIELDS } from '@/lib/workspace/persistence/workspace-session-teammate-views'
import { snapshotKillAllTerminalSurfaceIds } from '@/components/shared/kill-all-terminal-surfaces'
import { collectTerminalProviderSnapshotPtyIds } from '@/components/terminal/provider-snapshots/terminal-provider-snapshot-pty-inventory'
import { buildMobileSessionTabSnapshots } from '@/runtime/sync-runtime-graph/mobile-session-snapshots'
import { indexTerminalTabsByWorktree } from '@/runtime/sync-runtime-graph/graph-state'
import { getRuntimeLivenessTargetWorktrees } from '@/lib/agent-session/hibernation/agent-hibernation-host-evidence'
import { agentSenderAliasParts } from '@/runtime/native-chat/agent-senders/agent-sender-alias-projection'
import { assessWindowCloseRunningWork } from '@/components/terminal/tab-lifecycle/window-close-running-work'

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
  tabGroups: [{ id: 'g-1', activeTabId: 'tab-1', tabOrder: ['tab-1', 'doc-1', 'page-1'] }],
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
    }
  ]
}

function ownerWithATab(): void {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({ activeWorktreeId: HOME })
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
  act(() => useAppStore.getState().setTeammateView(HOME, VIEW))
  await vi.waitFor(() => expect(push).not.toBeNull())
  act(() => push?.({ ok: true, result: { type: 'snapshot', ...frame } }))
  // Precondition: the view really drew into this window's store.
  expect(useAppStore.getState().tabsByWorktree[VIEW]?.map((tab) => tab.ptyId)).toEqual([PTY])
  return {
    unsubscribe,
    leave: () => {
      act(() => useAppStore.getState().setTeammateView(HOME, null))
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
    useAppStore.setState({ workspaceDocHistory: before.workspaceDocHistory ?? [] })
    expect(recordsNaming(drawn)).toEqual([])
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
    expect([...getRuntimeLivenessTargetWorktrees(state).keys()]).not.toContain(VIEW)
    expect(
      agentSenderAliasParts(state)
        .map((part) => part.key)
        .filter((key) => key.includes(VIEW))
    ).toEqual([])
    await assessWindowCloseRunningWork({ isQuitting: false })
    expect(probedPtyIds).not.toContain(PTY)
    leave()
  })
})
