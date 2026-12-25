// A refused or failed delete must not put the old host's row into the list of the host the user switched to.
import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))
vi.mock('../../platform/haptics/haptics', () => ({
  triggerError: () => {},
  triggerMediumImpact: () => {}
}))

let settleRemove: (reply: unknown) => void = () => {}
let failRemove: (error: Error) => void = () => {}
vi.mock('./worktree-remove-request', () => ({
  requestWorktreeRemove: () =>
    new Promise((resolve, reject) => {
      settleRemove = resolve
      failRemove = reject
    })
}))
vi.mock('./archive-hook-run-decision', () => ({
  decideArchiveHookRun: async () => ({ kind: 'skip' })
}))

const { useHostScreenState } = await import('../use-host-screen-state')
const { useHostWorktreeDelete } = await import('./use-host-worktree-delete')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook only compares clients.
const clientA = { name: 'A' } as unknown as RpcClient
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
const clientB = { name: 'B' } as unknown as RpcClient

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these fields.
const rowA = { worktreeId: 'repoA::/a/feature', repoId: 'repoA', hostId: 'local' } as Worktree
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
const rowB = { worktreeId: 'repoB::/b/main', repoId: 'repoB', hostId: 'local' } as Worktree

const refusal = { accepted: false, refusal: { code: 'worktree_dirty', message: 'dirty' } }

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

// Host A's list shows rowA, and the user confirms deleting it; the host has not replied yet.
async function deleteOnHostA() {
  const queryClient = new QueryClient()
  let latest!: {
    state: ReturnType<typeof useHostScreenState>
    del: ReturnType<typeof useHostWorktreeDelete>
  }
  function Harness({ hostId, client }: { hostId: string; client: RpcClient }) {
    const state = useHostScreenState(hostId)
    // Stands in for useHostScreenIdentity, which keeps clientRef on the desktop shown.
    state.clientRef.current = client
    const del = useHostWorktreeDelete({
      client,
      clientForRow: () => client,
      fetchWorktrees: async () => {},
      state
    })
    latest = { state, del }
    return null
  }
  const render = (hostId: string, client: RpcClient) =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(Harness, { hostId, client })
    )
  act(() => {
    renderer = create(render('host-a', clientA))
  })
  act(() => {
    latest.state.setWorktrees([rowA])
    latest.state.setLastKnownWorktrees([rowA])
  })
  let pending!: Promise<void>
  await act(async () => {
    pending = latest.del.handleDeleteWorktree(rowA)
    await Promise.resolve()
  })
  expect(latest.state.worktrees).toEqual([])
  return {
    lists: () => [latest.state.worktrees, latest.state.lastKnownWorktrees],
    // The embedded HostScreen stays mounted; useHostScreenIdentity reseeds the lists with B's rows.
    switchToHostB: () => {
      act(() => {
        renderer!.update(render('host-b', clientB))
      })
      act(() => {
        latest.state.setWorktrees([rowB])
        latest.state.setLastKnownWorktrees([rowB])
      })
    },
    answer: (settle: () => void) =>
      act(async () => {
        settle()
        await pending
      })
  }
}

it("keeps host A's refused delete row out of host B's list after a host switch", async () => {
  const run = await deleteOnHostA()
  run.switchToHostB()
  await run.answer(() => settleRemove(refusal))

  expect(run.lists()).toEqual([[rowB], [rowB]])
})

it("keeps host A's failed delete row out of host B's list after a host switch", async () => {
  const run = await deleteOnHostA()
  run.switchToHostB()
  await run.answer(() => failRemove(new Error('connection closed')))

  expect(run.lists()).toEqual([[rowB], [rowB]])
})

it('puts the row back when its own host refuses the delete', async () => {
  const run = await deleteOnHostA()
  await run.answer(() => settleRemove(refusal))

  expect(run.lists()).toEqual([[rowA], [rowA]])
})
