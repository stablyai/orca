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
import { mountFixture } from '../../test-support/rpc-recording/react-mounting/recorder-fixture-shape'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { HostScreenState } from '../use-host-screen-state'
import { useHostWorktreeDelete } from './use-host-worktree-delete'

const relayed = vi.hoisted(() => ({ hosts: [] as { hostId: string }[] | null }))

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('../../worktree/execution-hosts/relay-hosts-feed', () => ({
  relayHostsFeed: () => ({ getAllSnapshot: () => relayed.hosts })
}))

const UNREACHABLE = "Couldn't reach the desktop. Try again."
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
let taken: boolean[]
let deletes: ReturnType<typeof useHostWorktreeDelete>
let renderer: ReactTestRenderer | undefined
let replaceClient: () => void

beforeEach(() => {
  connected = true
  connectedAt = 1
  rows = [row]
  taken = []
  relayed.hosts = []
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
  const Screen = (props: { client: RpcClient }) => {
    deletes = useHostWorktreeDelete({
      client: props.client,
      clientForRow: () => client,
      fetchWorktrees: async () => {},
      onRowTaken: (_row, isTaken) => taken.push(isTaken),
      state
    })
    return null
  }
  act(() => {
    renderer = create(createElement(Screen, { client }))
  })
  replaceClient = () => renderer?.update(createElement(Screen, { client: { ...client } }))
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
const pressDelete = () => settle(() => void deletes.handleDeleteWorktree(row))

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
  connectedAt = 2
  await reply(2, { ui: { trustedOrcaHooks: {} } })
  expect(sent()).toHaveLength(3)
  expectNothingDeleted()
})

it.each([
  ['its reply was lost', () => fake.requests[2].reject(new Error('Connection closed'))],
  // Older computers refuse the first request, and the save goes on with others.
  [
    'an older computer needed more requests',
    () =>
      fake.requests[2].resolve({
        id: '2',
        ok: false,
        error: { code: 'method_not_found', message: 'Unknown method' }
      })
  ]
])('neither saves nor deletes on a new connection when %s', async (_case, answer) => {
  await pressDelete()
  await reply(0, SCRIPT)
  await reply(1, { ui: { trustedOrcaHooks: {} } })
  await settle(() => void deletes.approveArchiveTrust(true))
  connectedAt = 2
  await settle(answer)
  expect(sent()).toEqual(['repo.hooks', 'ui.get', 'ui.mutateOrcaHookTrust'])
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

it('gives a taken row back when a replaced connection leaves its script prompt behind', async () => {
  await pressDelete()
  await reply(0, SCRIPT)
  await reply(1, { ui: { trustedOrcaHooks: {} } })
  expect(taken.at(-1)).toBe(true)
  await settle(replaceClient)
  expect(taken.at(-1)).toBe(false)
  expect(deletes.archiveTrustRequest).toBeNull()
  expect(sent()).not.toContain('worktree.rm')
})

// Security: an approval for the desktop's project must not run a same-id project's script elsewhere.
it.each([
  [
    'a server lists the row',
    { ...row, hostId: 'runtime:wsl' as const },
    [{ hostId: 'runtime:wsl' }]
  ],
  ['another host may share the id', row, [{ hostId: 'runtime:wsl' }]],
  ['the other hosts are not known yet', row, null]
])(
  'asks before running a script under a project-wide approval when %s',
  async (_case, item, hosts) => {
    relayed.hosts = hosts
    await settle(() => void deletes.handleDeleteWorktree(item))
    await reply(0, SCRIPT)
    await reply(1, { ui: { trustedOrcaHooks: { 'repo-1': { all: { approvedAt: 1 } } } } })
    expect(deletes.archiveTrustRequest?.prompt.contentHash).toBe('hash-1')
    expect(sent()).not.toContain('worktree.rm')
  }
)

it('keeps a project-wide approval when the computer reaches no other host', async () => {
  await pressDelete()
  await reply(0, SCRIPT)
  await reply(1, { ui: { trustedOrcaHooks: { 'repo-1': { all: { approvedAt: 1 } } } } })
  expect(sent()).toContain('worktree.rm')
})
