import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { expect, it, vi } from 'vitest'
import {
  createEditorStore,
  createEditorTabsStore
} from '@/store/slices/editor/editor-slice-test-harness'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { hasPendingEntityTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { resolveMarkdownPreviewTarget } from '@/store/slices/editor/file-ids/editor-file-ids'
import { drawTabsFromMain } from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { openDroppedMarkdownPreview } from './open-dropped-markdown-preview'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await importOriginal<typeof RuntimeRpcCallModule>())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const file = {
  filePath: '/repo/docs/guide.md',
  relativePath: 'docs/guide.md',
  worktreeId: 'wt-1',
  runtimeEnvironmentId: null,
  language: 'markdown'
}

it('does not accept a file id when no editor tab was drawn', async () => {
  const store = createEditorStore()
  expect(await openDroppedMarkdownPreview(store.getState, file, 'wt-1')).toBe(false)
})

it('opens the ordinary preview linked to the existing edit buffer', async () => {
  const store = createEditorTabsStore()
  const drawn = await drawTabsFromMain(store)
  try {
    const editId = store.getState().openFile({ ...file, mode: 'edit' })
    expect(typeof editId).toBe('string')
    if (typeof editId !== 'string') {
      throw new Error('Expected an editor file id')
    }
    await drawn.settle()
    store.getState().setEditorDraft(editId, 'unsaved text')
    const opening = openDroppedMarkdownPreview(store.getState, file, 'wt-1')
    await drawn.settle()
    expect(await opening).toBe(true)
    const preview = store.getState().openFiles.find((entry) => entry.mode === 'markdown-preview')
    expect(preview?.markdownPreviewSourceFileId).toBe(editId)
    expect(store.getState().editorDrafts[editId]).toBe('unsaved text')
    expect(
      store.getState().unifiedTabsByWorktree['wt-1']?.some((tab) => tab.entityId === preview?.id)
    ).toBe(true)
  } finally {
    drawn.close()
  }
})

it('falls back when a new group placement is refused despite an existing preview', async () => {
  const store = createEditorTabsStore()
  const drawn = await drawTabsFromMain(store)
  try {
    const first = openDroppedMarkdownPreview(store.getState, file, 'wt-1')
    await drawn.settle()
    expect(await first).toBe(true)
    const left = store.getState().groupsByWorktree['wt-1']?.[0]?.id
    if (!left) {
      throw new Error('Expected a group')
    }
    const right = store.getState().createEmptySplitGroup('wt-1', left, 'right', { activate: true })
    if (!right) {
      throw new Error('Expected a split group')
    }
    await drawn.settle()
    layoutApplyTestTransport.answerWith({ refuse: 'invalid_params' })
    const opening = openDroppedMarkdownPreview(store.getState, file, 'wt-1')
    await drawn.settle()
    expect(await opening).toBe(false)
    expect(store.getState().unifiedTabsByWorktree['wt-1']?.map((tab) => tab.groupId)).toEqual([
      left
    ])
  } finally {
    drawn.close()
  }
})

it('settles and releases the placement when a store subscriber throws during opening', async () => {
  const store = createEditorTabsStore()
  const drawn = await drawTabsFromMain(store)
  const { id } = resolveMarkdownPreviewTarget(store.getState(), file, null)
  let unsubscribe = () => {}
  try {
    unsubscribe = store.subscribe(() => {
      unsubscribe()
      throw new Error('subscriber failed')
    })
    const opening = openDroppedMarkdownPreview(store.getState, file, 'wt-1')
    const result = await Promise.race([
      opening,
      new Promise((resolve) => setTimeout(() => resolve('timed out'), 200))
    ])
    expect(result).toBe(false)
    expect(hasPendingEntityTab('wt-1', id)).toBe(false)
  } finally {
    unsubscribe()
    drawn.close()
  }
})

it('reuses the preview in the requested group without drawing another tab', async () => {
  const store = createEditorTabsStore()
  const drawn = await drawTabsFromMain(store)
  try {
    const first = openDroppedMarkdownPreview(store.getState, file, 'wt-1')
    await drawn.settle()
    expect(await first).toBe(true)
    const before = store.getState().unifiedTabsByWorktree['wt-1']?.map((tab) => tab.id)
    const reopened = openDroppedMarkdownPreview(store.getState, file, 'wt-1')
    await drawn.settle()
    expect(await reopened).toBe(true)
    expect(store.getState().unifiedTabsByWorktree['wt-1']?.map((tab) => tab.id)).toEqual(before)
  } finally {
    drawn.close()
  }
})
