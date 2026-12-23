// `terminal create --background`: only a person's switch may give the terminal a tab. A restart finds
// a live process that no layout holds, which is what Orca otherwise puts back in a tab.
import { expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { bindPaneFirst } from '../layout/bind-first-pane.test-fixture'
import {
  REPO,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../layout/main-owned-workspace-runtime-fixture'

const INCARNATION = '22222222-2222-4222-8222-222222222222'
const LOST_PTY = `${WORKTREE_ID}@@0badcafe`

type HostSession = { id: string; terminalHandle?: string; paneKey?: string }

/** One run of Orca over `saved`; `running` is what its PTY host still holds, which outlives the run. */
async function startOrca(running: HostSession[], saved = getDefaultWorkspaceSession()) {
  const fixture = await setupMainOwnedWorkspace({ canRecoverPersistentLocalPtys: () => true })
  const { runtime, session, setSession } = fixture
  setSession(saved)
  const worktree = { id: WORKTREE_ID, repoId: REPO.id, path: REPO.path }
  const scope = { ...worktree, connectionId: null, repo: REPO, folderWorkspace: null }
  Object.assign(runtime['store'] ?? {}, {
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined
  })
  Object.assign(runtime, {
    resolveWorkspaceSelector: async () => worktree,
    resolveGitWorktreeSelector: async () => worktree,
    getResolvedWorktreeMap: async () => new Map([[WORKTREE_ID, worktree]]),
    resolveTerminalWorkspaceLaunchScope: async () => scope
  })
  runtime.setPtyController({
    spawn: async ({ sessionId: id = 'pty-unnamed', tabId = '', leafId = '', ...args }) => {
      running.push({ id, terminalHandle: args.preAllocatedHandle, paneKey: `${tabId}:${leafId}` })
      if (args.persistHostSessionBinding) {
        bindPaneFirst(runtime, { worktreeId: WORKTREE_ID, tabId, leafId, ptyId: id })
      }
      return { id, incarnationId: INCARNATION }
    },
    listProcesses: async () =>
      running.map((live) => ({ ...live, cwd: '/', title: 'sh', incarnationId: INCARNATION })),
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null
  })
  return {
    runtime,
    session,
    ptyOfEachTab: () =>
      (session().tabsByWorktree[WORKTREE_ID] ?? []).map(
        (tab) => Object.values(session().terminalLayoutsByTabId[tab.id]?.ptyIdsByLeafId ?? {})[0]
      ),
    // What a phone or a paired desktop shows as tabs.
    ptyOfEachClientRow: async () =>
      (await runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)).tabs.map((tab) =>
        tab.type === 'terminal' ? tab.ptyId : tab.type
      ),
    listed: async (handle: string) =>
      (await runtime.listTerminals(`id:${WORKTREE_ID}`)).terminals.find(
        (terminal) => terminal.handle === handle
      )
  }
}

it('shows a tabless terminal in no tab, across a restart too, until someone opens it', async () => {
  const running: HostSession[] = []
  const first = await startOrca(running)
  const { handle, tabId } = await first.runtime.createTerminal(`id:${WORKTREE_ID}`, {
    tabless: true
  })
  const [{ id: ptyId, paneKey = '' }] = running

  expect(tabId).toBeUndefined()
  expect(first.ptyOfEachTab()).toEqual([])
  expect(await first.ptyOfEachClientRow()).toEqual([])
  expect(await first.listed(handle)).toMatchObject({ ptyId, tabless: true, connected: true })

  running.push({ id: LOST_PTY, terminalHandle: 'term_lost' })
  const { runtime, session, ptyOfEachTab, ptyOfEachClientRow, listed } = await startOrca(
    running,
    first.session()
  )
  await runtime.placeUnshownLiveTerminals()

  // Only the terminal that lost its tab is put back in one.
  expect(ptyOfEachTab()).toEqual([LOST_PTY])
  expect(await ptyOfEachClientRow()).toEqual([LOST_PTY])
  expect(await listed(handle)).toMatchObject({ ptyId, tabless: true, connected: true })
  // Orchestration still addresses it by the pane key its process exports.
  expect(runtime.getTerminalPaneKey(handle)).toBe(paneKey)
  expect(runtime.getTerminalHandleForPaneKey(paneKey)).toBe(handle)

  const [openTabId, openLeafId] = paneKey.split(':')
  const claimed = { terminal: handle, ptyId, incarnationId: INCARNATION }
  await expect(
    runtime.adoptTerminalOrphans({
      worktree: `id:${WORKTREE_ID}`,
      expectedTopologyRevision: runtime['getTerminalTopologyRevision'](WORKTREE_ID),
      claims: [{ ...claimed, tabId: openTabId, leafId: openLeafId }]
    })
  ).rejects.toThrow('terminal_orphan_owner_mismatch')
  expect(ptyOfEachTab()).toEqual([LOST_PTY])

  await runtime.focusTerminal(handle)
  await runtime.focusTerminal(handle)

  expect(ptyOfEachTab()).toEqual([LOST_PTY, ptyId])
  expect(session().terminalLayoutsByTabId[openTabId]?.ptyIdsByLeafId).toEqual({
    [openLeafId]: ptyId
  })
  expect((await listed(handle))?.tabless).toBeUndefined()
})
