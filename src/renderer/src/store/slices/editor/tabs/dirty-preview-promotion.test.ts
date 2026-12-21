import { afterEach, expect, it, vi } from 'vitest'
import {
  _resetLayoutFramePositionForTests,
  noteLayoutFramePosition
} from '@/runtime/workspace-layout/frames/layout-frame-position'
import type { LayoutApplyReply } from '../../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { createTestStore } from '../../../testing/app-store-test-fixture'
import { buildLayoutFrameStorePatch } from '../../../workspace-layout/frames/workspace-layout-frame-store-patch'
import type { LayoutFrameSlices } from '../../../workspace-layout/frames/workspace-layout-frame-slices'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'

const rpc = vi.hoisted(
  (): {
    commands: { type: string; tabId?: string; dirtyTabIds?: string[] }[]
    replies: ((reply: LayoutApplyReply) => void)[]
  } => ({ commands: [], replies: [] })
)

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn(
    (_target: unknown, _method: string, params: { command: { type: string } }) =>
      new Promise<LayoutApplyReply>((resolve) => {
        rpc.commands.push(params.command)
        rpc.replies.push(resolve)
      })
  )
}))

afterEach(() => {
  rpc.commands.length = 0
  rpc.replies.length = 0
  _resetLayoutFramePositionForTests()
})

const WT = 'wt-1'
const GROUP = 'group-1'

function editorTab(id: string, entityId: string): Tab {
  return {
    id,
    entityId,
    groupId: GROUP,
    worktreeId: WT,
    contentType: 'editor',
    label: entityId,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0,
    isPreview: true
  }
}

// A local workspace: main owns its layout, and its frames draw the tabs.
function mainOwnedStore() {
  const store = createTestStore()
  store.setState({
    activeWorktreeId: WT,
    repos: [{ id: 'repo-1', path: '/repo', displayName: 'repo', badgeColor: '#000', addedAt: 0 }],
    worktreesByRepo: { 'repo-1': [makeWorktree({ id: WT, repoId: 'repo-1', path: '/repo' })] },
    groupsByWorktree: { [WT]: [{ id: GROUP, worktreeId: WT, activeTabId: null, tabOrder: [] }] },
    activeGroupIdByWorktree: { [WT]: GROUP }
  })
  return store
}

const open = (filePath: string) => ({
  filePath,
  relativePath: filePath,
  worktreeId: WT,
  language: 'typescript',
  mode: 'edit' as const
})

it('promotes a preview edited before main drew its tab, once the frame draws it', async () => {
  const store = mainOwnedStore()
  const fileId = await store.getState().openFile(open('/repo/a.ts'), {
    preview: true,
    targetGroupId: GROUP
  })
  const tabId = rpc.commands[0]!.tabId!
  store.getState().markFileDirty(fileId!, true)
  // main's frame draws the tab (still a preview there), then its reply settles the open.
  store.setState({ unifiedTabsByWorktree: { [WT]: [editorTab(tabId, fileId!)] } })
  rpc.replies[0]!({ ok: true, frameSeq: 1, result: { tabId } })
  noteLayoutFramePosition(1)
  await vi.waitFor(() =>
    expect(rpc.commands).toContainEqual({ type: 'promotePreviewTab', tabId, workspace: WT })
  )
})

it('asks again to promote a dirty preview whose promotion was lost before another preview opens', async () => {
  const store = mainOwnedStore()
  store.setState({
    openFiles: [
      {
        id: '/repo/a.ts',
        filePath: '/repo/a.ts',
        relativePath: 'a.ts',
        worktreeId: WT,
        language: 'typescript',
        isDirty: true,
        mode: 'edit'
      }
    ],
    editorDrafts: { '/repo/a.ts': 'unsaved' },
    unifiedTabsByWorktree: { [WT]: [editorTab('tab-a', '/repo/a.ts')] }
  })
  await store.getState().openFile(open('/repo/b.ts'), { preview: true, targetGroupId: GROUP })
  expect(
    rpc.commands.map(({ type, tabId, dirtyTabIds }) => ({ type, tabId, dirtyTabIds }))
  ).toEqual([
    { type: 'promotePreviewTab', tabId: 'tab-a', dirtyTabIds: undefined },
    { type: 'openEditorTab', tabId: expect.any(String), dirtyTabIds: ['tab-a'] }
  ])
})

// A paired server answers an open after main's later frames: one may replace the tab it drew.
it('drops the clean record and selection of an open whose drawn tab a frame removes before main answers', async () => {
  const store = mainOwnedStore()
  const fileId = await store.getState().openFile(open('/repo/c.ts'), {
    preview: true,
    targetGroupId: GROUP
  })
  const tabId = rpc.commands[0]!.tabId!
  store.setState({ unifiedTabsByWorktree: { [WT]: [editorTab(tabId, fileId!)] } })
  const drawn = store.getState()
  const built: LayoutFrameSlices = {
    ...drawn,
    unifiedTabsByWorktree: { [WT]: [] },
    openFiles: [],
    activeFileIdByWorktree: {},
    activeTabTypeByWorktree: {}
  }
  store.setState(buildLayoutFrameStorePatch(drawn, built, [WT]))
  expect(store.getState().openFiles).toEqual([])
  expect(store.getState().activeFileIdByWorktree[WT]).toBeUndefined()
})
