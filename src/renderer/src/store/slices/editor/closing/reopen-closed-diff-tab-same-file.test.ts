// @vitest-environment happy-dom

import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, expect, it, vi } from 'vitest'
import { createEditorTabsStore } from '../editor-slice-test-harness'
import { openUncommittedEntry } from '@/components/right-sidebar/source-control/listing/open-uncommitted-entry'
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

let drawn: TabsDrawnFromMain | null = null

afterEach(() => {
  drawn?.close()
  drawn = null
})

it('reopens a closed diff without replacing another diff of the same file', async () => {
  const store = createEditorTabsStore()
  drawn = await drawTabsFromMain(store)
  for (const area of ['staged', 'unstaged'] as const) {
    openUncommittedEntry(
      store.getState(),
      'wt-1',
      '/repo',
      { path: 'src/app.ts', status: 'modified', area },
      { preview: false }
    )
    await drawn.settle()
  }
  const staged = 'wt-1::diff::staged::src/app.ts'
  const unstaged = 'wt-1::diff::unstaged::src/app.ts'
  const unstagedTab = store
    .getState()
    .unifiedTabsByWorktree['wt-1']?.find((tab) => tab.entityId === unstaged)
  if (!unstagedTab) {
    throw new Error('missing unstaged tab')
  }
  store.getState().closeUnifiedTab(unstagedTab.id)
  await drawn.settle()

  expect(store.getState().reopenClosedEditorTab('wt-1')).toBe(true)
  await drawn.settle()

  const state = store.getState()
  const diffs = (state.unifiedTabsByWorktree['wt-1'] ?? []).map((tab) => [
    tab.entityId,
    state.openFiles.find((file) => file.id === tab.entityId)?.diffSource
  ])
  expect(diffs.sort()).toEqual([
    [staged, 'staged'],
    [unstaged, 'unstaged']
  ])
  expect(state.activeFileId).toBe(unstaged)
})
