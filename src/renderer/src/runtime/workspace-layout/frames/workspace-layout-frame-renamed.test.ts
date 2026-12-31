import { expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import { makeLayout, pane, setupFrames, TAB_ID } from './local-pty-retirement.test-fixture'

const OLD = 'folder:11111111-1111-4111-8111-111111111111'
const NEW = 'repo-1::/work/shop::workspace:11111111-1111-4111-8111-111111111111'
const FILE = '/work/shop/notes.ts'

function layoutWithFile(key: string): PublishedWorkspaceLayout {
  const layout = makeLayout(key, [pane('pty-1', 1)])
  return {
    ...layout,
    groups: [{ id: `grp-${TAB_ID}`, tabIds: [TAB_ID, 'file-tab'] }],
    tabs: [
      ...layout.tabs,
      {
        id: 'file-tab',
        kind: 'editor',
        entityId: FILE,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        createdAt: 1_700_000_000_000,
        customTitle: null,
        color: null
      }
    ],
    editorFiles: [{ filePath: FILE, relativePath: 'notes.ts', language: 'typescript' }]
  }
}

it('keeps an unopened workspace’s tabs and unsaved text when a frame renames it before the window does', async () => {
  const { store, emit } = setupFrames(OLD)
  await emit({
    type: 'snapshot',
    epoch: 'epoch-1',
    seq: 1,
    workspaces: [{ key: OLD, layout: layoutWithFile(OLD) }]
  })
  store.getState().setEditorDraft(FILE, 'unsaved')
  store.getState().markFileDirty(FILE, true)

  await emit({
    type: 'records',
    epoch: 'epoch-1',
    seq: 2,
    workspaces: [
      { key: OLD, change: 'removed' },
      { key: NEW, change: 'layout', layout: layoutWithFile(NEW) }
    ]
  })

  const state = store.getState()
  expect(Object.keys(state.unifiedTabsByWorktree)).toEqual([NEW])
  expect(state.unifiedTabsByWorktree[NEW]?.map((tab) => tab.id)).toEqual([TAB_ID, 'file-tab'])
  expect(state.tabsByWorktree[NEW]?.map((tab) => tab.id)).toEqual([TAB_ID])
  expect(state.openFiles.map((file) => [file.id, file.worktreeId])).toEqual([[FILE, NEW]])
  expect(state.editorDrafts[FILE]).toBe('unsaved')
  // Clicking the old row before the window's own rename makes an empty root under the old id.
  store.getState().ensureWorktreeRootGroup(OLD)
  store.getState().migrateWorktreeIdentity(OLD, NEW)
  const renamed = store.getState()
  expect(Object.keys(renamed.groupsByWorktree)).toEqual([NEW])
  expect(renamed.groupsByWorktree[NEW]?.map((group) => group.id)).toEqual([`grp-${TAB_ID}`])
  expect(renamed.layoutByWorktree[NEW]).toEqual({ type: 'leaf', groupId: `grp-${TAB_ID}` })
  expect(renamed.activeGroupIdByWorktree[NEW]).toBe(`grp-${TAB_ID}`)
})
