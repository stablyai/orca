import { describe, expect, it, vi } from 'vitest'
import { buildWorkspaceSessionPayload } from '../../../../lib/workspace/persistence/workspace-session'
import { buildWorkspaceSessionPatch } from '../../../../lib/workspace/persistence/workspace-session-patch'
import { buildWorkspaceSessionKeyedWrite } from '../../../../lib/workspace/persistence/workspace-session-keyed-write'
import { createUnifiedTabSessionCache } from '../../../../lib/workspace/persistence/workspace-session-unified-tabs'
import { UNIFIED_TITLE_SCOPE } from '../../../../lib/workspace/persistence/workspace-session-title-partitions'
import { createTestStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'

vi.mock('sonner', () => ({ toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() } }))

const WORKTREE_ID = 'repo-1::/workspace'
const WORKSPACE_FILE = '/workspace/a.ts'
const HOST_MARKDOWN = '/home/allen/notes/README.md'
const UNIFIED_FIELDS = [
  'unifiedTabsByWorktree',
  'groupsByWorktree',
  'layoutByWorktree',
  'activeGroupIdByWorktree'
] as const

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

function openHostMarkdownPreview(store: ReturnType<typeof prepareStore>): void {
  const { openFile, openMarkdownPreview } = store.getState()
  openFile(
    {
      filePath: WORKSPACE_FILE,
      relativePath: 'a.ts',
      worktreeId: WORKTREE_ID,
      language: 'typescript',
      mode: 'edit',
      runtimeEnvironmentId: null
    },
    { preview: false, suppressActiveRuntimeFallback: true }
  )
  openFile(
    {
      filePath: HOST_MARKDOWN,
      relativePath: HOST_MARKDOWN,
      worktreeId: WORKTREE_ID,
      language: 'markdown',
      mode: 'edit',
      readOnly: true,
      hostBrowse: true,
      runtimeEnvironmentId: null
    },
    { preview: false, forceContentReload: true, suppressActiveRuntimeFallback: true }
  )
  const source = store.getState().openFiles.find((file) => file.filePath === HOST_MARKDOWN)!
  openMarkdownPreview(
    {
      filePath: HOST_MARKDOWN,
      relativePath: source.relativePath,
      worktreeId: WORKTREE_ID,
      language: 'markdown',
      runtimeEnvironmentId: null
    },
    { sourceFileId: source.id }
  )
}

const isHostChrome = (entityId: string) => entityId.includes(HOST_MARKDOWN)

describe('Markdown preview of an Explorer Host file', () => {
  it('is session-only on the whole write and across a restart', () => {
    const store = prepareStore()
    openHostMarkdownPreview(store)
    const liveTabs = store.getState().unifiedTabsByWorktree[WORKTREE_ID] ?? []
    expect(liveTabs.some((tab) => tab.entityId === `markdown-preview::${HOST_MARKDOWN}`)).toBe(true)

    const persisted = buildWorkspaceSessionPayload(store.getState())
    expect(persisted.unifiedTabs?.[WORKTREE_ID]?.map((tab) => tab.entityId)).toEqual([
      WORKSPACE_FILE
    ])

    const restarted = prepareStore()
    restarted.getState().hydrateTabsSession(persisted)
    restarted.getState().hydrateEditorSession(persisted)
    const tabs = restarted.getState().unifiedTabsByWorktree[WORKTREE_ID] ?? []
    expect(tabs.map((tab) => tab.entityId)).toEqual([WORKSPACE_FILE])
    const tabIds = new Set(tabs.map((tab) => tab.id))
    for (const group of restarted.getState().groupsByWorktree[WORKTREE_ID] ?? []) {
      expect(group.tabOrder.every((tabId) => tabIds.has(tabId))).toBe(true)
    }
  })

  it('is dropped by the keyed title write exactly as by the whole write', () => {
    const store = prepareStore()
    openHostMarkdownPreview(store)
    const cache = createUnifiedTabSessionCache()
    buildWorkspaceSessionPatch(store.getState(), UNIFIED_FIELDS, cache)
    store.setState((state) => ({
      unifiedTabsByWorktree: {
        [WORKTREE_ID]: state.unifiedTabsByWorktree[WORKTREE_ID]!.map((tab) =>
          tab.entityId === WORKSPACE_FILE ? { ...tab, label: 'a.ts — renamed' } : tab
        )
      }
    }))
    const state = store.getState()

    const keyed = buildWorkspaceSessionKeyedWrite(
      state,
      new Map([[UNIFIED_TITLE_SCOPE, new Set([WORKTREE_ID])]]),
      cache
    )
    const whole = buildWorkspaceSessionPatch(state, UNIFIED_FIELDS, createUnifiedTabSessionCache())

    expect(keyed, 'the title write stays keyed').not.toBeNull()
    expect(keyed?.unifiedTabs?.[WORKTREE_ID]).toEqual(whole.unifiedTabs?.[WORKTREE_ID])
    expect(keyed?.tabGroups?.[WORKTREE_ID]).toEqual(whole.tabGroups?.[WORKTREE_ID])
    // Equal to the keyed write above, and typed: no Host preview tab or its group chrome.
    const written = whole.unifiedTabs?.[WORKTREE_ID] ?? []
    expect(written.some((tab) => isHostChrome(tab.entityId))).toBe(false)
    const writtenIds = new Set(written.map((tab) => tab.id))
    for (const group of whole.tabGroups?.[WORKTREE_ID] ?? []) {
      expect(group.tabOrder.every((tabId) => writtenIds.has(tabId))).toBe(true)
    }
  })
})
