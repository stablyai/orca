// Data loss: a forced delete must not go out on a connection the user did not press Delete on, nor
// without its archive script because the question about that script got no answer.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { mountFixture } from '../../test-support/mount-fixture'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { HostScreenState } from '../use-host-screen-state'
import { useHostWorktreeDelete } from './use-host-worktree-delete'
import { deleteLossAllowsForce, type WorkspaceDeleteLoss } from './workspace-delete-loss'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

const UNREACHABLE = "Couldn't reach your computer. Try again."
const SCRIPT = { archiveTrust: { contentHash: 'hash-1', scriptContent: 'make clean' } }
const row = mountFixture<Worktree>({
  worktreeId: 'repo-1::/w/feature',
  repoId: 'repo-1',
  repo: 'marlin',
  displayName: 'feature',
  branch: 'feature'
})

let connected: boolean
let connectedAt: number
let fake: FakeRpcClient
let rows: Worktree[]
let taken: (boolean | 'deleted')[]
let deletes: ReturnType<typeof useHostWorktreeDelete>
let renderer: ReactTestRenderer | undefined
let replaceClient: () => void
let drawElsewhere: () => void

beforeEach(() => {
  connected = true
  connectedAt = 1
  rows = [row]
  taken = []
  fake = createFakeRpcClient()
  const client: RpcClient = {
    ...fake,
    getState: () => (connected ? 'connected' : 'reconnecting'),
    getLastConnectedAt: () => connectedAt,
    // The transports run beforeSend as the frame goes out.
    sendRequest: async (...args) => {
      args[2]?.beforeSend?.()
      return fake.sendRequest(...args)
    }
  }
  const setRows = (next: Worktree[] | ((list: Worktree[]) => Worktree[])) => {
    rows = typeof next === 'function' ? next(rows) : next
  }
  const state = mountFixture<HostScreenState>({
    clientRef: { current: client },
    desktopRepos: [{ id: 'repo-1' }],
    serverWorkspaces: { hosts: [], worktrees: [] },
    setActionError: () => {},
    setLastKnownWorktrees: () => {},
    setWorktrees: setRows
  })
  type Props = {
    client: RpcClient
    onRowTaken?: (row: Worktree, isTaken: boolean | 'deleted') => void
  }
  const Screen = (props: Props) => {
    deletes = useHostWorktreeDelete({
      ...props,
      clientForRow: () => client,
      fetchWorktrees: async () => {},
      state
    })
    return null
  }
  const mount = (props: Props) => {
    act(() => {
      renderer = create(createElement(Screen, props))
    })
    replaceClient = () =>
      renderer?.update(createElement(Screen, { ...props, client: { ...client } }))
  }
  mount({ client })
  drawElsewhere = () => {
    act(() => renderer?.unmount())
    mount({ client, onRowTaken: (_row, isTaken) => taken.push(isTaken) })
  }
})

afterEach(() => {
  act(() => renderer?.unmount())
})

const sent = () => fake.requests.map((request) => request.method)
const settle = (step: () => void) =>
  act(async () => {
    step()
    await new Promise((resolve) => setImmediate(resolve))
  })
const reply = (index: number, result: unknown) =>
  settle(() => fake.requests[index].resolve(rpcSuccess(String(index), result)))
const pressDelete = () => settle(() => void deletes.handleDeleteWorktree(row, true))

function expectNothingDeleted(): void {
  expect(sent()).not.toContain('worktree.rm')
  expect(rows).toEqual([row])
  expect(deletes.deleteFailure?.message).toBe(UNREACHABLE)
}

it('sends nothing when Delete is pressed while disconnected', async () => {
  connected = false
  await pressDelete()
  expect(sent()).toEqual([])
  expectNothingDeleted()
})

it('does not delete without the archive script when the lookup gets no answer', async () => {
  await pressDelete()
  expect(sent()).toEqual(['repo.hooks'])
  await settle(() =>
    fake.requests[0].reject(markRpcDeliveryUnknown(new Error('Connection closed')))
  )
  expectNothingDeleted()
})

it('does not delete when the connection was replaced while a script answer was saved', async () => {
  await pressDelete()
  await reply(0, SCRIPT)
  await reply(1, { ui: { trustedOrcaHooks: {} } })
  expect(deletes.archiveTrustRequest).not.toBeNull()
  await settle(() => void deletes.approveArchiveTrust(true))
  await reply(2, SCRIPT)
  connectedAt = 2
  await reply(3, { ui: { trustedOrcaHooks: {} } })
  expect(sent()).toHaveLength(4)
  expectNothingDeleted()
})

it.each([
  ['its reply was lost', () => fake.requests[3].reject(new Error('Connection closed'))],
  // Older computers refuse the first request, and the save goes on with others.
  [
    'an older computer needed more requests',
    () =>
      fake.requests[3].resolve({
        id: '3',
        ok: false,
        error: { code: 'method_not_found', message: 'Unknown method' }
      })
  ]
])('neither saves nor deletes on a new connection when %s', async (_case, answer) => {
  await pressDelete()
  await reply(0, SCRIPT)
  await reply(1, { ui: { trustedOrcaHooks: {} } })
  await settle(() => void deletes.approveArchiveTrust(true))
  await reply(2, SCRIPT)
  connectedAt = 2
  await settle(answer)
  expect(sent()).toEqual(['repo.hooks', 'ui.get', 'repo.hooks', 'ui.mutateOrcaHookTrust'])
  expectNothingDeleted()
})

it('does not delete when the connection was replaced during Delete Anyway', async () => {
  await pressDelete()
  await reply(0, { archiveTrust: null })
  await settle(() =>
    fake.requests[1].resolve({
      id: '1',
      ok: false,
      error: { code: 'worktree_archive_hook_failed', message: 'exited 1' }
    })
  )
  expect(deletes.archiveHookFailure?.message).toBe('exited 1')
  await settle(() => deletes.deleteDespiteArchiveHookFailure())
  connectedAt = 2
  await reply(2, { archiveTrust: null })
  expect(sent()).toEqual(['repo.hooks', 'worktree.rm', 'repo.hooks'])
  expect(rows).toEqual([row])
  expect(deletes.deleteFailure?.message).toBe(UNREACHABLE)
})

// Home hides the row by this alone, so a failure that says nothing would look like a finished delete.
it('gives a taken row back when the computer refuses the delete', async () => {
  drawElsewhere()
  await pressDelete()
  await reply(0, { archiveTrust: null })
  expect(taken.at(-1)).toBe(true)
  await settle(() =>
    fake.requests[1].resolve({
      id: '1',
      ok: false,
      error: { code: 'worktree_busy', message: 'Git is busy' }
    })
  )
  expect(taken.at(-1)).toBe(false)
  expect(deletes.deleteFailure?.message).toBe('Git is busy')
})

it('hands an accepted delete to the list, which may still show that it failed', async () => {
  drawElsewhere()
  await pressDelete()
  await reply(0, { archiveTrust: null })
  await reply(1, { removed: false, removing: true })
  expect(taken.at(-1)).toBe('deleted')
})

it('gives a taken row back when a replaced connection leaves its script prompt behind', async () => {
  drawElsewhere()
  await pressDelete()
  await reply(0, SCRIPT)
  await reply(1, { ui: { trustedOrcaHooks: {} } })
  expect(taken.at(-1)).toBe(true)
  await settle(replaceClient)
  expect(taken.at(-1)).toBe(false)
  expect(deletes.archiveTrustRequest).toBeNull()
  expect(sent()).not.toContain('worktree.rm')
})

// Security: a project-wide approval may belong to a same-id project on a host Home never read.
it('runs a script from a list elsewhere only once that script is approved', async () => {
  drawElsewhere()
  await pressDelete()
  await reply(0, SCRIPT)
  await reply(1, { ui: { trustedOrcaHooks: { 'repo-1': { all: { approvedAt: 1 } } } } })
  expect(sent()).toEqual(['repo.hooks', 'ui.get'])
  expect(deletes.archiveTrustRequest?.prompt.versionOnly).toBe(true)

  // Even an Always trust answer saves this version alone.
  await settle(() => void deletes.approveArchiveTrust(true))
  await reply(2, SCRIPT)
  expect(fake.requests[3].args.slice(0, 2)).toEqual([
    'ui.mutateOrcaHookTrust',
    { action: 'confirm', repoId: 'repo-1', kind: 'archive', contentHash: 'hash-1' }
  ])
  await reply(3, { ui: { trustedOrcaHooks: {} } })
  expect(sent()).toHaveLength(5)
  expect(fake.requests[4].args[1]).toMatchObject({ runHooks: true })
})

it("keeps a project-wide approval on the computer's own page", async () => {
  await pressDelete()
  await reply(0, SCRIPT)
  await reply(1, { ui: { trustedOrcaHooks: { 'repo-1': { all: { approvedAt: 1 } } } } })
  expect(sent()).toEqual(['repo.hooks', 'ui.get', 'worktree.rm'])
  expect(fake.requests[2].args[1]).toMatchObject({ runHooks: true })
})

// Security: only the script the user read may run, or be trusted from then on.
it('asks again instead of approving a script that changed while its prompt was open', async () => {
  await pressDelete()
  await reply(0, SCRIPT)
  await reply(1, { ui: { trustedOrcaHooks: {} } })
  await settle(() => void deletes.approveArchiveTrust(true))
  await reply(2, { archiveTrust: { contentHash: 'hash-2', scriptContent: 'rm -rf build' } })
  await reply(3, { ui: { trustedOrcaHooks: {} } })
  expect(sent()).toEqual(['repo.hooks', 'ui.get', 'repo.hooks', 'ui.get'])
  expect(deletes.archiveTrustRequest?.prompt).toMatchObject({
    changed: true,
    contentHash: 'hash-2',
    scriptContent: 'rm -rf build'
  })
})

it.each([
  ['is gone', () => reply(2, { archiveTrust: null })],
  [
    'can no longer be read',
    () =>
      settle(() =>
        fake.requests[2].resolve({
          id: '2',
          ok: false,
          error: { code: 'internal', message: 'No answer from the server' }
        })
      )
  ]
])(
  'does not delete without the script the user just approved when it %s',
  async (_case, answer) => {
    await pressDelete()
    await reply(0, SCRIPT)
    await reply(1, { ui: { trustedOrcaHooks: {} } })
    await settle(() => void deletes.approveArchiveTrust(false))
    await answer()
    expect(sent()).toEqual(['repo.hooks', 'ui.get', 'repo.hooks'])
    expect(rows).toEqual([row])
    // The computer answered, so it was not out of reach.
    expect(deletes.deleteFailure?.message).toBe('Failed to trust archive script.')
  }
)

it('deletes once when an approval is pressed twice', async () => {
  await pressDelete()
  await reply(0, SCRIPT)
  await reply(1, { ui: { trustedOrcaHooks: {} } })
  await settle(() => {
    void deletes.approveArchiveTrust(false)
    void deletes.approveArchiveTrust(false)
  })
  await reply(2, SCRIPT)
  expect(sent()).toEqual(['repo.hooks', 'ui.get', 'repo.hooks', 'worktree.rm'])
})

it("still runs the approved script when Don't run is pressed right after", async () => {
  await pressDelete()
  await reply(0, SCRIPT)
  await reply(1, { ui: { trustedOrcaHooks: {} } })
  await settle(() => {
    void deletes.approveArchiveTrust(false)
    deletes.skipArchiveHook()
  })
  await reply(2, SCRIPT)
  expect(sent()).toEqual(['repo.hooks', 'ui.get', 'repo.hooks', 'worktree.rm'])
  expect(fake.requests[3].args[1]).toMatchObject({ runHooks: true })
})

it.each<[string, WorkspaceDeleteLoss, boolean]>([
  ['no changes', { kind: 'known', changeCount: 0, ignoredFiles: null }, false],
  ['still checking', { kind: 'checking' }, false],
  ['changes that will be lost', { kind: 'known', changeCount: 2, ignoredFiles: null }, true],
  ['changes that could not be checked', { kind: 'unchecked' }, true]
])(
  'lets the computer check for changes unless the confirm answered: %s',
  async (_said, loss, discards) => {
    await settle(() => void deletes.handleDeleteWorktree(row, deleteLossAllowsForce(loss, row)))
    await reply(0, SCRIPT)
    await reply(1, { ui: { trustedOrcaHooks: {} } })
    await settle(() => deletes.skipArchiveHook())
    expect(sent().at(-1)).toBe('worktree.rm')
    expect(fake.requests.at(-1)?.args[1]).toEqual({
      worktree: `id:${row.worktreeId}`,
      force: true,
      ...(discards ? {} : { keepUncommittedChanges: true }),
      runHooks: false
    })
  }
)
