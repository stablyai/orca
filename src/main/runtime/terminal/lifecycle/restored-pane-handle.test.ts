import { expect, it } from 'vitest'
import { withBoundPane } from '../layout/bind-first-pane.test-fixture'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../layout/orca-runtime-layout-owner-start-fixture'

it('keeps the replacement pane handle when inventory replays the previous process handle', async () => {
  const worktreeId = WORKTREE_ID
  const { runtime, store, session } = setupLayoutOwnerRuntime()
  Object.assign(store, {
    getWorkspaceSessionHostIds: () => ['local'],
    getWorktreeMeta: () => undefined,
    getAllWorktreeMeta: () => ({})
  })
  const tabId = 'tab-restored'
  const leafId = '11111111-1111-4111-8111-111111111111'
  const ptyId = `${worktreeId}@@restored`
  const terminalHandle = 'term_predecessor'
  const pane = { tabId, leafId, ptyId, worktreeId }
  const incarnationId = 'replacement'
  store.setWorkspaceSession(withBoundPane(session(), { ...pane, incarnationId: 'original' }))
  runtime.registerPty(ptyId, worktreeId, null, {
    tabId,
    leafId,
    incarnationId: 'original',
    terminalHandle
  })
  store.setWorkspaceSession(withBoundPane(session(), { ...pane, incarnationId }))
  runtime.onPtySpawned(ptyId, incarnationId)
  runtime.registerPty(ptyId, worktreeId, null, { tabId, leafId, incarnationId, terminalHandle })
  await runtime.syncWindowGraph(1, {
    tabs: [{ tabId, worktreeId, title: 'Terminal', activeLeafId: leafId, layout: null }],
    leaves: [{ ...pane, paneRuntimeId: 1 }]
  })
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    listProcesses: async () => [
      { id: ptyId, cwd: '/workspace', title: '', worktreeId, incarnationId, terminalHandle }
    ]
  })

  const listHandle = async () => {
    const { terminals } = await runtime.listTerminals(`id:${worktreeId}`)
    expect(terminals).toHaveLength(1)
    expect(terminals[0]).toMatchObject({ tabId, leafId, ptyId, incarnationId })
    return terminals[0].handle
  }
  const handle = await listHandle()
  expect(handle).not.toBe(terminalHandle)
  expect(await listHandle()).toBe(handle)
})
