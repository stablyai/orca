// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import type { AppState } from '../../../types'
import { createEditorTabsStore } from '../editor-slice-test-harness'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '../../tabs/tabs-drawn-from-main.test-fixture'

// Why: upstream's main owns the layout now; splits land only once main's frames draw them.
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

const WT = 'repo1::/tmp/feature'
let drawn: TabsDrawnFromMain

async function openPreview(store: StoreApi<AppState>, name: string): Promise<void> {
  store.getState().openFile(
    {
      filePath: `/repo/${name}.ts`,
      relativePath: `${name}.ts`,
      worktreeId: WT,
      language: 'typescript',
      mode: 'edit'
    },
    { preview: true }
  )
  await drawn.settle()
}

describe('preview state when the second pane opens beside the first', async () => {
  let store: StoreApi<AppState>

  beforeEach(async () => {
    store = createEditorTabsStore()
    drawn = await drawTabsFromMain(store)
  })

  afterEach(() => drawn.close())

  it('keeps the left preview and its backing file when the next preview splits', async () => {
    await openPreview(store, 'a')
    await openPreview(store, 'b')

    const state = store.getState()
    expect(state.groupsByWorktree[WT]).toHaveLength(2)
    // Why: the redirect means a.ts was not replaced, so its OpenFile must survive.
    expect(state.openFiles.filter((file) => file.worktreeId === WT)).toHaveLength(2)
    const tabs = state.unifiedTabsByWorktree[WT] ?? []
    const left = tabs.find((tab) => tab.entityId?.includes('a.ts'))
    const right = tabs.find((tab) => tab.entityId?.includes('b.ts'))
    expect(left).toBeTruthy()
    expect(right).toBeTruthy()
    expect(left?.groupId).not.toBe(right?.groupId)
    for (const tab of tabs) {
      expect(state.openFiles.some((file) => file.id === tab.entityId)).toBe(true)
    }
    // Nothing was closed, so nothing belongs on the recently-closed stack.
    expect(state.recentlyClosedEditorTabsByWorktree?.[WT] ?? []).toHaveLength(0)
  })

  it('once split in two content panes, replaces the preview opposite the focused pane', async () => {
    for (const name of ['a', 'b', 'c']) {
      await openPreview(store, name)
    }

    const state = store.getState()
    expect(state.groupsByWorktree[WT]).toHaveLength(2)
    const tabs = state.unifiedTabsByWorktree[WT] ?? []
    // b.ts took focus on the right, so c.ts replaced a.ts on the left.
    expect(tabs.some((tab) => tab.entityId?.includes('a.ts'))).toBe(false)
    expect(tabs.some((tab) => tab.entityId?.includes('b.ts'))).toBe(true)
    expect(tabs.some((tab) => tab.entityId?.includes('c.ts'))).toBe(true)
    for (const tab of tabs) {
      expect(state.openFiles.some((file) => file.id === tab.entityId)).toBe(true)
    }
  })

  it('opens a diff over a lone pane and replaces the previous diff preview there', async () => {
    await openPreview(store, 'a')
    for (const name of ['b', 'c']) {
      store.getState().openDiff(WT, `/repo/${name}.ts`, `${name}.ts`, 'typescript', false, {
        preview: true
      })
      await drawn.settle()
    }

    const state = store.getState()
    expect(state.groupsByWorktree[WT]).toHaveLength(1)
    const tabs = state.unifiedTabsByWorktree[WT] ?? []
    expect(tabs.some((tab) => tab.entityId?.includes('a.ts'))).toBe(false)
    expect(tabs.some((tab) => tab.entityId?.includes('b.ts'))).toBe(false)
    expect(tabs.some((tab) => tab.entityId?.includes('c.ts'))).toBe(true)
    for (const tab of tabs) {
      expect(state.openFiles.some((file) => file.id === tab.entityId)).toBe(true)
    }
  })
})
