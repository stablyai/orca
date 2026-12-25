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

const names = ['a.ts', 'b.ts', 'c.ts', 'd.ts']

let drawn: TabsDrawnFromMain | null = null

afterEach(() => {
  drawn?.close()
  drawn = null
})

function stripNames(store: ReturnType<typeof createEditorTabsStore>): string[] {
  const tabs = store.getState().unifiedTabsByWorktree['wt-1'] ?? []
  const order = store.getState().groupsByWorktree['wt-1']?.[0]?.tabOrder ?? []
  return order.map(
    (id) =>
      tabs
        .find((tab) => tab.id === id)
        ?.entityId.split('/')
        .pop() ?? id
  )
}

it.each([
  ['Close Tabs to the Right from a', 0, 'closeTabsToRight' as const],
  ['Close Other Tabs from c', 2, 'closeOtherTabs' as const]
])('reopens tabs closed by %s in their old order', async (_case, keptIndex, close) => {
  const store = createEditorTabsStore()
  drawn = await drawTabsFromMain(store)
  for (const name of names) {
    store.getState().openFile({
      filePath: `/repo/${name}`,
      relativePath: name,
      worktreeId: 'wt-1',
      language: 'typescript',
      mode: 'edit'
    })
    await drawn.settle()
  }
  expect(stripNames(store)).toEqual(names)
  const groupId = store.getState().groupsByWorktree['wt-1']?.[0]?.id
  const keptTabId = store.getState().groupsByWorktree['wt-1']?.[0]?.tabOrder[keptIndex]
  if (!groupId || !keptTabId) {
    throw new Error('missing tab')
  }
  store.getState()[close](keptTabId)
  await drawn.settle()
  expect(stripNames(store)).toEqual([names[keptIndex]])

  for (let i = 0; i < names.length - 1; i++) {
    expect(store.getState().reopenClosedEditorTab('wt-1')).toBe(true)
    await drawn.settle()
  }

  expect(stripNames(store)).toEqual(names)
})
