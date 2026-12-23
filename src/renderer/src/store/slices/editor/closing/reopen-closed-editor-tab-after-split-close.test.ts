// @vitest-environment happy-dom

import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, expect, it, vi } from 'vitest'
import { createEditorTabsStore } from '../editor-slice-test-harness'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '../../tabs/tabs-drawn-from-main.test-fixture'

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

const guide = {
  filePath: '/repo/docs/guide.md',
  relativePath: 'docs/guide.md',
  worktreeId: 'wt-1',
  language: 'markdown',
  mode: 'edit' as const
}

function requireId(id: string | null | undefined, label: string): string {
  if (!id) {
    throw new Error(`missing ${label}`)
  }
  return id
}

let drawn: TabsDrawnFromMain | null = null

afterEach(() => {
  drawn?.close()
  drawn = null
})

it('reopens into the surviving tab after the closed tab’s split group collapsed', async () => {
  const store = createEditorTabsStore()
  drawn = await drawTabsFromMain(store)
  store.getState().openFile(guide)
  await drawn.settle()
  const leftGroupId = requireId(store.getState().groupsByWorktree['wt-1']?.[0]?.id, 'left group')
  const rightGroupId = requireId(
    store.getState().createEmptySplitGroup('wt-1', leftGroupId, 'right', { activate: true }),
    'right group'
  )
  await drawn.settle()
  store.getState().openFile(guide, { targetGroupId: rightGroupId })
  await drawn.settle()
  const rightTabId = requireId(
    store.getState().unifiedTabsByWorktree['wt-1']?.find((tab) => tab.groupId === rightGroupId)?.id,
    'right tab'
  )
  store.getState().closeUnifiedTab(rightTabId)
  await drawn.settle()
  expect(store.getState().groupsByWorktree['wt-1']?.map((group) => group.id)).toEqual([leftGroupId])

  expect(store.getState().reopenClosedEditorTab('wt-1')).toBe(true)
  await drawn.settle()

  const tabs = store.getState().unifiedTabsByWorktree['wt-1'] ?? []
  expect(tabs.map((tab) => [tab.groupId, tab.entityId])).toEqual([[leftGroupId, guide.filePath]])
  expect(store.getState().groupsByWorktree['wt-1']?.[0]?.activeTabId).toBe(tabs[0]?.id)
})

it('restores a scoped Markdown preview with its original read authority', async () => {
  const store = createEditorTabsStore()
  drawn = await drawTabsFromMain(store)
  const scope = {
    version: 1 as const,
    workspaceId: 'wt-1',
    workspaceRoot: '/repo',
    executionHostId: 'local',
    runtimeEnvironmentId: null,
    relativePath: 'docs/guide.md',
    canonicalRoot: '/repo',
    canonicalPath: '/repo/docs/guide.md',
    generation: 'scope-1'
  }
  store.getState().openMarkdownPreview(guide, { markdownDropReadScope: scope })
  await drawn.settle()
  const tab = store
    .getState()
    .unifiedTabsByWorktree['wt-1']?.find((entry) => entry.entityId.includes('markdown-preview'))
  expect(tab).toBeDefined()
  store.getState().closeUnifiedTab(tab!.id)
  await drawn.settle()
  expect(store.getState().reopenClosedEditorTab('wt-1')).toBe(true)
  await drawn.settle()
  expect(
    store.getState().openFiles.find((file) => file.mode === 'markdown-preview')
      ?.markdownDropReadScope
  ).toEqual(scope)
})
