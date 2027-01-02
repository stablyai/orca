// @vitest-environment happy-dom
import { expect, it, onTestFinished, vi } from 'vitest'
import { useAppStore } from '@/store'
import { drawTabsFromMain } from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { openLinkedFileInEditor } from './terminal-file-link-editor-open'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (orig) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await orig())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (orig) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await orig())
)

it('keeps a chat heading only until a newer link request, even one that opens nothing', async () => {
  useAppStore.setState({
    activeWorktreeId: 'wt-1',
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: 'wt-1', repoId: 'repo-1', path: '/repo', hostId: 'local' })]
    }
  })
  const drawn = await drawTabsFromMain(useAppStore)
  onTestFinished(() => {
    drawn.close()
    useAppStore.setState(useAppStore.getInitialState(), true)
  })
  const open = (name: string, isCurrentRequest: () => boolean) =>
    openLinkedFileInEditor(
      { filePath: `/repo/${name}`, relativePath: name, worktreeId: 'wt-1' },
      null,
      { line: null, column: null, markdownAnchor: name },
      isCurrentRequest
    )
  const armed = () => useAppStore.getState().pendingMarkdownAnchor?.anchor

  const older = beginLinkOpenRequest()
  const newer = beginLinkOpenRequest()
  open('newer.md', newer)
  await drawn.settle()
  expect(armed()).toBe('newer.md')
  open('older.md', older)
  await drawn.settle()
  expect(armed()).not.toBe('older.md')

  open('shown.md', beginLinkOpenRequest())
  await drawn.settle()
  expect(armed()).toBe('shown.md')
  // Waiting for the active pane instead would move the caret under a later click's typing.
  const shown = useAppStore
    .getState()
    .unifiedTabsByWorktree['wt-1'].find((tab) => tab.entityId.endsWith('shown.md'))
  expect(useAppStore.getState().pendingMarkdownAnchor?.viewStateId).toBe(shown?.id ?? 'no tab')
  beginLinkOpenRequest()
  expect(armed()).toBeUndefined()

  // A link inside the editor keeps its heading, as before chat links could arm one.
  open('replaced.md', beginLinkOpenRequest())
  await drawn.settle()
  expect(armed()).toBe('replaced.md')
  useAppStore.getState().setPendingMarkdownAnchor({ fileId: 'editor-link', anchor: 'inner' })
  beginLinkOpenRequest()
  expect(armed()).toBe('inner')
})
