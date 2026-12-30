// Guards #30861's floating-tab poll bug (first #9343): polling the floating workspace must not read the repo list or the PTY inventory.
import { expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { setupLayoutOwnerRuntime } from '../layout/orca-runtime-layout-owner-start-fixture'
import { LazyRuntimeRepositoryForkBackfill } from '../../construction/lazy-runtime-host-controllers'

const TAB_ID = 'floating-tab'
const LEAF_ID = '22222222-2222-4222-8222-222222222222'
const PTY_ID = `${FLOATING_TERMINAL_WORKTREE_ID}@@pty-1`

it('polls floating tabs with one liveness check per terminal and no repo or process inventory', async () => {
  // The startup fork backfill reads repos on its own schedule; this counts only the poll's reads.
  vi.spyOn(LazyRuntimeRepositoryForkBackfill.prototype, 'start').mockImplementation(() => {})
  const { runtime, store, session } = setupLayoutOwnerRuntime()
  const getRepos = vi.spyOn(store, 'getRepos')
  const saved = session()
  store.parts.sessionSnapshots.setWorkspaceSession({
    ...saved,
    activeWorktreeId: FLOATING_TERMINAL_WORKTREE_ID,
    activeTabIdByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: TAB_ID },
    tabsByWorktree: {
      [FLOATING_TERMINAL_WORKTREE_ID]: [
        {
          id: TAB_ID,
          ptyId: PTY_ID,
          worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
          title: 'Floating Terminal',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    terminalLayoutsByTabId: {
      [TAB_ID]: {
        root: { type: 'leaf', leafId: LEAF_ID },
        activeLeafId: LEAF_ID,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_ID]: PTY_ID }
      }
    }
  })
  const hasPty = vi.fn((ptyId: string) => ptyId === PTY_ID)
  const listProcesses = vi.fn(async () => [])
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    hasPty,
    listProcesses
  })
  getRepos.mockClear()

  const selector = `id:${FLOATING_TERMINAL_WORKTREE_ID}`
  for (let poll = 0; poll < 2; poll++) {
    await runtime.parts.tabs.listMobileSessionTabs(selector)
    await runtime.parts.queries.listTerminals(selector)
  }

  expect((await runtime.parts.queries.listTerminals(selector)).terminals).toEqual([
    expect.objectContaining({ worktreeId: FLOATING_TERMINAL_WORKTREE_ID, connected: true })
  ])
  // 5 reads of one floating terminal.
  expect(hasPty).toHaveBeenCalledTimes(5)
  expect(listProcesses).not.toHaveBeenCalled()
  expect(getRepos).not.toHaveBeenCalled()
})
