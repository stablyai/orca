import { expect, it } from 'vitest'
import { setupLayoutOwnerRuntime, WORKTREE_ID } from './orca-runtime-layout-owner-start-fixture'

const worktree = `id:${WORKTREE_ID}`

// A worktree with `count` terminal tabs, as `orca terminal` sees it from that worktree's directory.
async function setupTerminals(count: number) {
  const { runtime, store } = setupLayoutOwnerRuntime()
  const resolved = { id: WORKTREE_ID, repoId: 'repo-1', path: '/workspace', connectionId: null }
  Object.assign(store, {
    getWorkspaceSessionHostIds: () => ['local'],
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined
  })
  Object.assign(runtime, {
    resolveWorkspaceSelector: async () => resolved,
    getResolvedWorktreeMap: async () => new Map([[WORKTREE_ID, resolved]])
  })
  const terminals: Awaited<ReturnType<typeof runtime.createTerminal>>[] = []
  for (let index = 0; index < count; index += 1) {
    terminals.push(await runtime.createTerminal(worktree, {}))
  }
  const group = store.getWorkspaceSession().tabGroups?.[WORKTREE_ID]?.[0]
  if (!group) {
    throw new Error('the worktree has no tab group')
  }
  // The desktop window shows `tabId` in this worktree (the user clicked it).
  const showInWindow = async (tabId: string) => {
    runtime.attachWindow(1)
    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      viewByWorkspace: {
        [WORKTREE_ID]: {
          activeGroupId: group.id,
          activeTabByGroup: { [group.id]: tabId },
          recentTabsByGroup: { [group.id]: terminals.map((terminal) => terminal.tabId!) }
        }
      }
    })
  }
  return { runtime, terminals, showInWindow }
}

it('resolves the terminal tab the desktop shows when --terminal is omitted, not the first tab', async () => {
  const { runtime, terminals, showInWindow } = await setupTerminals(2)
  const second = terminals[1]
  await showInWindow(second!.tabId!)

  // `orca terminal send --text ...` run from this worktree's directory, without --terminal.
  const handle = await runtime.resolveActiveTerminal(worktree)

  expect(handle).toBe(second!.handle)
})

it('still refuses to guess an identity among several terminals', async () => {
  const { runtime, terminals, showInWindow } = await setupTerminals(2)
  await showInWindow(terminals[1]!.tabId!)

  await expect(
    runtime.resolveActiveTerminal(worktree, { requireUnambiguous: true })
  ).rejects.toThrow('no_active_terminal')
})
