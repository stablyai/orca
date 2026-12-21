// @vitest-environment happy-dom

import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, expect, it, vi } from 'vitest'
import { takeMarkdownPreviewContent } from '@/components/editor/loading/markdown-preview-preload'
import { createEditorTabsStore } from '../editor-slice-test-harness'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '../../tabs/tabs-drawn-from-main.test-fixture'
import { closedEditorFileSnapshot } from './closed-editor-file-snapshot'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply({
    ...(await importOriginal<typeof RuntimeRpcCallModule>()),
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

let drawn: TabsDrawnFromMain | undefined

afterEach(() => {
  drawn?.close()
  drawn = undefined
})

it('does not restore a closed preview’s staged disk content', async () => {
  const store = createEditorTabsStore()
  drawn = await drawTabsFromMain(store)
  store.getState().openMarkdownPreview(
    {
      filePath: '/repo/docs/guide.md',
      relativePath: 'docs/guide.md',
      worktreeId: 'wt-1',
      language: 'markdown'
    },
    { preloadedContent: 'old disk text' }
  )
  await drawn.settle()
  const preview = store.getState().openFiles.find((file) => file.mode === 'markdown-preview')
  const tab = store
    .getState()
    .unifiedTabsByWorktree['wt-1']?.find((item) => item.entityId === preview?.id)
  if (!preview || !tab) {
    throw new Error('Expected a markdown preview tab')
  }

  const snapshot = closedEditorFileSnapshot(preview)
  store.getState().closeUnifiedTab(tab.id)
  await drawn.settle()
  expect(store.getState().openFiles.some((file) => file.id === preview.id)).toBe(false)

  // Preview tabs normally stay out of undo history. Exercise the snapshot contract on restore.
  store.setState({
    recentlyClosedEditorTabsByWorktree: { 'wt-1': [{ ...snapshot, reopenId: preview.id }] }
  })
  expect(store.getState().reopenClosedEditorTab('wt-1')).toBe(true)
  await drawn.settle()
  const restored = store.getState().openFiles.find((file) => file.mode === 'markdown-preview')
  if (!restored) {
    throw new Error('Expected a restored markdown preview')
  }
  expect(takeMarkdownPreviewContent(restored)).toBeUndefined()
})
