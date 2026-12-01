// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { GitHistoryResult } from '../../../../../shared/git/history/git-history-types'

const loads = vi.hoisted((): ((result: GitHistoryResult) => void)[] => [])

vi.mock('@/runtime/source-control/git/runtime-git-status-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getRuntimeGitHistory: () => new Promise((resolve) => loads.push(resolve))
}))
vi.mock('@/store', async () => {
  const { createEditorTabsStore } = await import('@/store/slices/editor/editor-slice-test-harness')
  return { useAppStore: createEditorTabsStore() }
})
vi.mock('@/store/index', async () => await import('@/store'))

const { useAppStore: store } = await import('@/store')
const { GitGraphHistoryController } = await import('./git-graph-history-controller')

const ID = 'repo-1::/repo'
const SIBLING = 'repo-1::/sibling'

function setHeads(head: string, siblingHead = 's1'): void {
  store.setState({
    worktreesByRepo: {
      'repo-1': [
        makeWorktree({ id: ID, repoId: 'repo-1', path: '/repo', head }),
        makeWorktree({ id: SIBLING, repoId: 'repo-1', path: '/sibling', head: siblingHead })
      ]
    }
  })
}

async function answer(id: string): Promise<void> {
  loads.at(-1)!({
    items: [{ id, parentIds: [], subject: id, message: id }],
    hasIncomingChanges: false,
    hasOutgoingChanges: false,
    hasMore: false,
    limit: 50
  })
  await vi.waitFor(() => expect(controller.view.getState().result?.items[0]?.id).toBe(id))
  await new Promise((resolve) => setTimeout(resolve))
}

let controller: InstanceType<typeof GitGraphHistoryController>

beforeEach(() => {
  loads.length = 0
  store.setState(store.getInitialState(), true)
  store.setState({
    activeWorktreeId: ID,
    repos: [{ id: 'repo-1', path: '/repo', displayName: 'r', badgeColor: '#000000', addedAt: 0 }]
  })
  setHeads('c1')
  controller = new GitGraphHistoryController(ID)
  return () => controller.dispose()
})

it('reloads once per head move, and once more for heads that moved mid-load', async () => {
  controller.attach()
  expect(loads).toHaveLength(1)
  await answer('c1')
  expect(loads).toHaveLength(1)

  setHeads('c1')
  expect(loads).toHaveLength(1)
  setHeads('c1', 's2')
  expect(loads).toHaveLength(2)

  setHeads('c2', 's2')
  setHeads('c3', 's2')
  expect(loads).toHaveLength(2)
  await answer('c2')
  expect(loads).toHaveLength(3)
  await answer('c3')
  expect(loads).toHaveLength(3)
})

it('holds a head move until a hidden graph is shown, and keeps pending actions valid', async () => {
  const detach = controller.attach()
  await answer('c1')
  const actionStillValid = controller.captureActionView()
  detach()
  setHeads('c2')
  expect(loads).toHaveLength(1)
  controller.attach()
  expect(loads).toHaveLength(2)
  await answer('c2')
  expect(actionStillValid()).toBe(true)
})
