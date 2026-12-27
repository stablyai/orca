import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildWorkspaceSessionPayload,
  SESSION_RELEVANT_FIELDS
} from '../../../../lib/workspace/persistence/workspace-session'
import { buildWorkspaceSessionPatch } from '../../../../lib/workspace/persistence/workspace-session-patch'
import { createTestStore } from '../../../testing/app-store-test-fixture'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '../../tabs/tabs-drawn-from-main.test-fixture'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { createUnifiedTabSessionCache } from '@/lib/workspace/persistence/workspace-session-unified-tabs'
import { saveWorkspaceLayout } from '#shared/workspace-layout/persistence/workspace-layout-save'
import { emptyLayoutBeside } from '#shared/workspace-layout/invariants/workspace-layout-model-rules'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await importOriginal())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)
vi.mock('sonner', () => ({ toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() } }))

const WORKTREE_ID = 'repo-1::/workspace'
const WORKSPACE_FILE = '/workspace/src/a.ts'
const HOST_FILE = '/home/allen/.bashrc'

function prepareStore() {
  const store = createTestStore()
  store.setState({
    repos: [
      { id: 'repo-1', path: '/workspace', displayName: 'Repo', badgeColor: '#000', addedAt: 0 }
    ],
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: WORKTREE_ID, repoId: 'repo-1', path: '/workspace' })]
    },
    activeWorktreeId: WORKTREE_ID
  })
  return store
}

let main: TabsDrawnFromMain | undefined

afterEach(() => {
  main?.close()
  main = undefined
})

async function openWorkspaceAndHostFiles(store: ReturnType<typeof prepareStore>): Promise<void> {
  main = await drawTabsFromMain(store)
  store.getState().openFile(
    {
      filePath: WORKSPACE_FILE,
      relativePath: 'src/a.ts',
      worktreeId: WORKTREE_ID,
      language: 'typescript',
      mode: 'edit',
      runtimeEnvironmentId: null
    },
    { preview: false, suppressActiveRuntimeFallback: true }
  )
  store.getState().openFile(
    {
      filePath: HOST_FILE,
      relativePath: HOST_FILE,
      worktreeId: WORKTREE_ID,
      language: 'shell',
      mode: 'edit',
      readOnly: true,
      hostBrowse: true,
      runtimeEnvironmentId: null
    },
    { preview: false, forceContentReload: true, suppressActiveRuntimeFallback: true }
  )
  await main.settle()
}

describe('Explorer Host mode tabs across restart', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('drops the Host tab chrome with its file and keeps group references valid', async () => {
    const store = prepareStore()
    await openWorkspaceAndHostFiles(store)
    const hostTab = store
      .getState()
      .unifiedTabsByWorktree[WORKTREE_ID]?.find(
        (tab) => tab.contentType === 'editor' && tab.entityId === HOST_FILE
      )
    expect(hostTab).toBeDefined()
    expect(store.getState().activeFileIdByWorktree[WORKTREE_ID]).toBe(hostTab?.entityId)

    const persisted = buildWorkspaceSessionPayload(store.getState())
    const restarted = prepareStore()
    restarted.getState().hydrateTabsSession(persisted)
    restarted.getState().hydrateEditorSession(persisted)
    const state = restarted.getState()

    const tabs = state.unifiedTabsByWorktree[WORKTREE_ID] ?? []
    expect(tabs.map((tab) => tab.entityId)).toEqual([WORKSPACE_FILE])
    expect(state.openFiles.map((file) => file.filePath)).toEqual([WORKSPACE_FILE])
    const tabIds = new Set(tabs.map((tab) => tab.id))
    for (const group of state.groupsByWorktree[WORKTREE_ID] ?? []) {
      expect(group.activeTabId === null || tabIds.has(group.activeTabId)).toBe(true)
      expect(group.tabOrder.every((tabId) => tabIds.has(tabId))).toBe(true)
    }
    expect(state.activeFileIdByWorktree[WORKTREE_ID]).not.toBe(hostTab?.entityId)
  })

  it('persists and patches the Host tab chrome once the file is reopened writable', async () => {
    const store = prepareStore()
    await openWorkspaceAndHostFiles(store)
    const before = store.getState()
    const cache = createUnifiedTabSessionCache()
    buildWorkspaceSessionPatch(before, ['unifiedTabsByWorktree'], cache)

    store.getState().openFile({
      filePath: HOST_FILE,
      relativePath: HOST_FILE,
      worktreeId: WORKTREE_ID,
      language: 'shell',
      mode: 'edit',
      runtimeEnvironmentId: null
    })
    await main?.settle()
    const after = store.getState()
    const persisted = buildWorkspaceSessionPayload(after)
    // Why: mirror the session writer, which patches only the fields whose references changed.
    const changed = SESSION_RELEVANT_FIELDS.filter((field) => before[field] !== after[field])
    const patch = buildWorkspaceSessionPatch(after, changed, cache)

    expect(
      persisted.unifiedTabs?.[WORKTREE_ID]?.map((tab) => tab.entityId),
      'full payload persists the writable tab'
    ).toContain(HOST_FILE)
    expect(
      persisted.openFilesByWorktree?.[WORKTREE_ID]?.map((file) => file.filePath),
      'full payload persists the writable file'
    ).toContain(HOST_FILE)
    expect(
      patch.unifiedTabs?.[WORKTREE_ID]?.map((tab) => tab.entityId),
      'incremental patch rewrites the tab chrome'
    ).toEqual([WORKSPACE_FILE, HOST_FILE])
  })

  it('keeps the Host file out of what main saves until it is reopened writable', async () => {
    const store = prepareStore()
    await openWorkspaceAndHostFiles(store)
    const savedPaths = () => {
      const layout = layoutApplyTestTransport.mainModel
      return (
        layout &&
        saveWorkspaceLayout({ ...emptyLayoutBeside(), layout }).openFilesByWorktree?.[
          WORKTREE_ID
        ]?.map((file) => file.filePath)
      )
    }
    expect(savedPaths()).toEqual([WORKSPACE_FILE])

    store.getState().openFile({
      filePath: HOST_FILE,
      relativePath: HOST_FILE,
      worktreeId: WORKTREE_ID,
      language: 'shell',
      mode: 'edit',
      runtimeEnvironmentId: null
    })
    await main?.settle()
    expect(savedPaths()).toEqual([WORKSPACE_FILE, HOST_FILE])
  })
})
