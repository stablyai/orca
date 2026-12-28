import { expect, it } from 'vitest'
import { getDaemonHistoryDir } from '../../../daemon/launch/daemon-launch-paths'
import { HistoryManager } from '../../../daemon/history/storage/history-manager'
import { mintPtySessionId } from '../../../daemon/sessions/pty-session-id'
import { withBoundPane } from '../layout/bind-first-pane.test-fixture'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../layout/orca-runtime-layout-owner-start-fixture'

const pane = {
  worktreeId: WORKTREE_ID,
  tabId: 'tab-dormant',
  leafId: '11111111-1111-4111-8111-111111111111'
}

async function saveHistory(ptyId: string, data: string): Promise<void> {
  const history = new HistoryManager(getDaemonHistoryDir())
  await history.openSession(ptyId, { cwd: '/workspace', cols: 80, rows: 24 })
  await history.appendIncrements(ptyId, 1, [{ kind: 'output', data }])
}

/** After a relaunch: the saved agent pane still names its dead terminal. */
async function dormantAgentPane(ptyId: string, scrollback?: string) {
  const { runtime, store, spawn, session } = setupLayoutOwnerRuntime()
  const worktree = { id: WORKTREE_ID, repoId: 'repo-1', path: '/workspace', connectionId: null }
  Object.assign(store, {
    getWorkspaceSessionHostIds: () => ['local'],
    getWorktreeMeta: () => undefined,
    getAllWorktreeMeta: () => ({})
  })
  Object.assign(runtime.parts.catalog, {
    resolveWorkspaceSelector: async () => worktree,
    getResolvedWorktreeMap: async () => new Map([[WORKTREE_ID, worktree]])
  })
  const saved = withBoundPane(session(), { ...pane, ptyId })
  store.parts.sessionSnapshots.setWorkspaceSession({
    ...saved,
    tabsByWorktree: {
      [WORKTREE_ID]: saved.tabsByWorktree[WORKTREE_ID].map((tab) => ({
        ...tab,
        launchAgent: 'claude'
      }))
    },
    terminalLayoutsByTabId: {
      [pane.tabId]: {
        ...saved.terminalLayoutsByTabId[pane.tabId],
        ...(scrollback ? { buffersByLeafId: { [pane.leafId]: scrollback } } : {})
      }
    }
  })
  runtime.parts.graph.attachWindow(1)
  await runtime.parts.graph.syncWindowGraph(1, { tabs: [], leaves: [] })
  const [listed] = (await runtime.parts.queries.listTerminals(`id:${WORKTREE_ID}`)).terminals
  expect(listed).toMatchObject({ ptyId: null, connected: false })
  return { runtime, spawn, handle: listed.handle }
}

it('reads a dormant agent pane from its saved history without starting it; a send starts it once', async () => {
  const ptyId = mintPtySessionId(WORKTREE_ID)
  await saveHistory(ptyId, 'one\r\ntwo\r\n$ ')
  const { runtime, spawn, handle } = await dormantAgentPane(ptyId)

  expect(await runtime.parts.queries.readTerminal(handle)).toMatchObject({
    handle,
    status: 'unknown',
    source: 'stream',
    tail: ['one', 'two', '$']
  })
  expect(await runtime.parts.queries.readTerminal(handle, { screen: true })).toMatchObject({
    status: 'unknown',
    source: 'screen-unavailable',
    tail: ['one', 'two', '$']
  })
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 1 })).toMatchObject({
    status: 'unknown',
    tail: ['two'],
    nextCursor: '2'
  })
  expect(spawn).not.toHaveBeenCalled()

  await runtime.parts.input.sendTerminal(
    handle,
    { text: 'hi', enter: true },
    { inputKind: 'driving' }
  )
  expect(spawn).toHaveBeenCalledOnce()

  // The cursor read before the send returns only what the started terminal prints.
  runtime.parts.ingestion.onPtyData('pty-1', 'answer one\r\nanswer two\r\n', 1)
  expect(await runtime.parts.queries.readTerminal(handle, { cursor: 2 })).toMatchObject({
    status: 'running',
    tail: ['answer one', 'answer two'],
    nextCursor: '4'
  })
  expect((await runtime.parts.queries.readTerminal(handle)).tail).toEqual([
    'answer one',
    'answer two'
  ])
})

it("never reads another workspace's history through a stale pane binding", async () => {
  const foreign = mintPtySessionId('repo-2::/other')
  await saveHistory(foreign, 'other workspace output\r\n')
  const { runtime, spawn, handle } = await dormantAgentPane(foreign)

  expect(await runtime.parts.queries.readTerminal(handle)).toMatchObject({
    status: 'unknown',
    tail: []
  })
  expect(spawn).not.toHaveBeenCalled()
})
