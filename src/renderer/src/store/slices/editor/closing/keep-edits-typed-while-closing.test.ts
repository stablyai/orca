import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'
import { registerPendingEditorFlush } from '../buffers/editor-pending-flush'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '../../tabs/tabs-drawn-from-main.test-fixture'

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

const NOTE = '/repo/note.md'
const OTHER = '/repo/other.md'
const state = () => useAppStore.getState()
const note = () => state().openFiles.find((file) => file.filePath === NOTE)
const tabIds = () => (state().unifiedTabsByWorktree['wt-1'] ?? []).map((tab) => tab.id)

let main: TabsDrawnFromMain
let unregister = (): void => {}

beforeEach(async () => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: 'wt-1', repoId: 'repo-1', path: '/repo', hostId: 'local' })]
    },
    activeWorktreeId: 'wt-1'
  })
  main = await drawTabsFromMain(useAppStore)
  for (const filePath of [NOTE, OTHER]) {
    void state().openFile(
      {
        filePath,
        relativePath: filePath.slice('/repo/'.length),
        worktreeId: 'wt-1',
        language: 'markdown',
        mode: 'edit',
        isUntitled: true,
        lastKnownDiskSignature: undefined
      },
      { preview: false }
    )
  }
  await main.settle()
})

afterEach(() => {
  unregister()
  main.close()
})

/** As the rich view does: dirty at once, its text only when flushed. */
function typeInRichView(): void {
  const { id } = note()!
  state().markFileDirty(id, true)
  unregister = registerPendingEditorFlush(id, () => state().setEditorDraft(id, 'typed late'))
}

it.each([
  ['its tab', () => state().closeUnifiedTab(tabIds()[0])],
  ['its file', () => state().closeFile(note()!.id)],
  ['every tab', () => state().closeUnifiedTabs(tabIds())]
])('text typed while main closes %s comes back unsaved on reopen', async (_name, close) => {
  close()
  typeInRichView()
  await main.settle()
  expect(note()).toBeUndefined()

  expect(state().reopenClosedEditorTab('wt-1')).toBe(true)
  await main.settle()
  expect(note()?.isDirty).toBe(true)
  expect(state().editorDrafts[note()!.id]).toBe('typed late')
})

it('a discarding close keeps no text', async () => {
  state().closeUnifiedTab(tabIds()[0], { discardUnsavedDraft: true })
  typeInRichView()
  await main.settle()
  expect(note()).toBeUndefined()
  expect(state().editorBufferKept).toEqual({})
})
