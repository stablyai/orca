// Data loss: a forced delete must not go out on a connection the user did not press Delete on, nor
// without its archive script because the question about that script got no answer.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { EMPTY_ORCA_HOOK_CONTENT_HASH } from '#shared/hashing/orca-hook-content-hash'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { mountFixture } from '../../test-support/mount-fixture'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { acceptedRowWrites } from '../../worktree/catalog/accepted-row-writes'
import { markRowDelete, rowDeletes, withoutDeletedRows } from '../../worktree/catalog/row-deletes'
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
const second = { ...row, worktreeId: 'repo-1::/w/second', worktreeInstanceId: 'seen' }
const third = { ...row, worktreeId: 'repo-1::/w/third' }

let connected: boolean
let connectedAt: number
let fake: FakeRpcClient
let askedAbout: unknown
let deletes: ReturnType<typeof useHostWorktreeDelete>
let renderer: ReactTestRenderer | undefined
let replaceClient: () => void
let returnToClient: () => void
let drawElsewhere: () => void

beforeEach(() => {
  connected = true
  connectedAt = 1
  askedAbout = null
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
  const state = mountFixture<HostScreenState>({
    clientRef: { current: client },
    desktopRepos: [{ id: 'repo-1' }],
    serverWorkspaces: { hosts: [], worktrees: [] },
    setActionError: () => {},
    setActionTarget: () => {},
    setConfirmDelete: (asked) => {
      askedAbout = asked
    }
  })
  type Props = { client: RpcClient; listElsewhere: boolean }
  const Screen = (props: Props) => {
    deletes = useHostWorktreeDelete({
      ...props,
      clientForRow: () => client,
      fetchWorktrees: async () => {},
      hostId: 'mac',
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
    returnToClient = () => renderer?.update(createElement(Screen, props))
  }
  mount({ client, listElsewhere: false })
  drawElsewhere = () => {
    act(() => renderer?.unmount())
    mount({ client, listElsewhere: true })
  }
})

afterEach(() => {
  act(() => renderer?.unmount())
  for (const each of [row, second, third]) {
    markRowDelete('mac', each, 'failed')
  }
})

/** What the computer's list shows of the one row it still has. */
const listed = (writesSeen?: number) =>
  withoutDeletedRows([row], rowDeletes().get('mac'), writesSeen)
const sent = () => fake.requests.map((request) => request.method)
const settle = (step: () => void) =>
  act(async () => {
    step()
    await new Promise((resolve) => setImmediate(resolve))
  })
const reply = (index: number, result: unknown) =>
  settle(() => fake.requests[index].resolve(rpcSuccess(String(index), result)))
const pressDelete = (item = row, force = true) =>
  settle(() => void deletes.handleDeleteWorktree(item, force))
const refuseForScript = (index: number) =>
  settle(() =>
    fake.requests[index].resolve({
      id: String(index),
      ok: false,
      error: { code: 'worktree_archive_hook_failed', message: 'exited 1' }
    })
  )

function expectNothingDeleted(): void {
  expect(sent()).not.toContain('worktree.rm')
  expect(listed()).toEqual([row])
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
  await reply(1, { ui: { trustedOrcaHooks: {} } })
  await settle(() =>
    fake.requests[2].resolve({
      id: '2',
      ok: false,
      error: { code: 'worktree_archive_hook_failed', message: 'exited 1' }
    })
  )
  const failure = deletes.deleteFailure
  expect(failure?.message).toBe('exited 1')
  await settle(() => {
    if (failure) {
      deletes.deleteDespiteArchiveHookFailure(failure)
      // As the sheet's Delete does.
      deletes.dismissDeleteFailure(failure)
    }
  })
  connectedAt = 2
  await reply(3, { archiveTrust: null })
  await reply(4, { ui: { trustedOrcaHooks: {} } })
  expect(sent()).toEqual(['repo.hooks', 'ui.get', 'worktree.rm', 'repo.hooks', 'ui.get'])
  expect(listed()).toEqual([row])
  expect(deletes.deleteFailure?.message).toBe(UNREACHABLE)
})

// Data loss: Delete on a message may not lose changes the confirm never named, nor reach another workspace.
it('deletes despite its script only the workspace asked about, and still keeps unshown changes', async () => {
  const other = { ...row, worktreeId: 'repo-1::/w/other' }
  await pressDelete({ ...row, worktreeInstanceId: 'seen' }, false)
  await reply(0, { archiveTrust: null })
  await reply(1, { ui: { trustedOrcaHooks: {} } })
  expect(fake.requests[2].args[1]).toMatchObject({ worktreeInstanceId: 'seen' })
  await refuseForScript(2)
  await pressDelete(other)
  await reply(3, { archiveTrust: null })
  await reply(4, { ui: { trustedOrcaHooks: {} } })
  await refuseForScript(5)
  const failure = deletes.deleteFailure
  await settle(() => failure && deletes.dismissDeleteFailure(failure))
  expect(deletes.deleteFailure?.item).toEqual(other)
  await settle(() => failure && deletes.deleteDespiteArchiveHookFailure(failure))
  await reply(6, { archiveTrust: null })
  await reply(7, { ui: { trustedOrcaHooks: {} } })
  expect(fake.requests[8].args[1]).toMatchObject({
    worktree: `id:${row.worktreeId}`,
    worktreeInstanceId: 'seen',
    keepUncommittedChanges: true,
    allowFailedArchiveHook: true
  })
})

it('gives the row back when the computer refuses the delete', async () => {
  await pressDelete()
  await reply(0, { archiveTrust: null })
  await reply(1, { ui: { trustedOrcaHooks: {} } })
  expect(listed(acceptedRowWrites())).toEqual([])
  await settle(() =>
    fake.requests[2].resolve({
      id: '2',
      ok: false,
      error: { code: 'worktree_busy', message: 'Git is busy' }
    })
  )
  expect(listed()).toEqual([row])
  expect(deletes.deleteFailure?.message).toBe('Git is busy')
})

it('hides an accepted delete until a list read after it, which may show that it failed', async () => {
  await pressDelete()
  await reply(0, { archiveTrust: null })
  await reply(1, { ui: { trustedOrcaHooks: {} } })
  const before = acceptedRowWrites()
  await reply(2, { removed: false, removing: true })
  expect(listed(before)).toEqual([])
  expect(listed(acceptedRowWrites())).toEqual([row])
})

it.each([
  ['a replaced connection leaves its script prompt behind', () => replaceClient()],
  ['its script prompt goes with the screen', () => renderer?.unmount()]
])('keeps the row listed when %s', async (_case, leave) => {
  await pressDelete()
  await reply(0, SCRIPT)
  await reply(1, { ui: { trustedOrcaHooks: {} } })
  expect(listed()).toEqual([row])
  await settle(leave)
  expect(listed()).toEqual([row])
  expect(sent()).not.toContain('worktree.rm')
})

const UNTRUSTED = { ui: { trustedOrcaHooks: {} } }
const replyToLast = (method: string, result: unknown) => reply(sent().lastIndexOf(method), result)
/** Each asks about its script; the first question stays up and the others wait behind it. */
async function pressAll(...items: Worktree[]): Promise<void> {
  for (const item of items) {
    await pressDelete(item)
    await replyToLast('repo.hooks', SCRIPT)
    await replyToLast('ui.get', UNTRUSTED)
  }
  expect(deletes.archiveTrustRequest?.item).toBe(items[0])
  expect(rowDeletes().get('mac')?.size).toBe(0)
}
const deleted = () =>
  fake.requests.flatMap(({ method, args }) => (method === 'worktree.rm' ? [args[1]] : []))

// Security: a script that changed while its delete waited must be the one it asks about.
it('asks for the next delete from a fresh read once the first question is closed', async () => {
  await pressAll(row, second)
  await settle(() => deletes.cancelArchiveTrust())
  expect(sent()).toHaveLength(5)
  const changed = { archiveTrust: { contentHash: 'hash-2', scriptContent: 'rm -rf build' } }
  await reply(4, changed)
  await reply(5, UNTRUSTED)
  expect(deletes.archiveTrustRequest?.item).toBe(second)
  expect(deletes.archiveTrustRequest?.prompt.contentHash).toBe('hash-2')
  await settle(() => void deletes.approveArchiveTrust(false))
  await reply(6, changed)
  expect(deleted()).toMatchObject([
    { worktree: 'id:repo-1::/w/second', worktreeInstanceId: 'seen', approvedArchiveHash: 'hash-2' }
  ])
})

// Data loss: trusting the project lets a waiting delete run unasked, so only its own press may allow it.
it.each([
  [
    'the phone reconnected while it waited',
    () => {
      connectedAt = 2
    },
    () => {}
  ],
  ['the computer changed while the answer was saved', () => {}, () => replaceClient()]
])('drops a waiting delete when %s', async (_case, whileWaiting, whileSaving) => {
  await pressAll(row, second)
  whileWaiting()
  await settle(() => void deletes.approveArchiveTrust(true))
  await reply(4, SCRIPT)
  expect(sent().at(-1)).toBe('ui.mutateOrcaHookTrust')
  await settle(whileSaving)
  await reply(5, UNTRUSTED)
  expect(sent()).toHaveLength(7)
  expect(deleted()).toMatchObject([{ worktree: 'id:repo-1::/w/feature' }])
  expect(withoutDeletedRows([second], rowDeletes().get('mac'))).toEqual([second])
})

it('keeps a waiting delete dropped when the computer comes back during its read', async () => {
  await pressAll(row, second)
  await settle(() => deletes.cancelArchiveTrust())
  await settle(() => replaceClient())
  await settle(() => returnToClient())
  await reply(4, SCRIPT)
  await reply(5, { ui: { trustedOrcaHooks: { 'repo-1': { all: { approvedAt: 1 } } } } })
  expect(sent()).toHaveLength(6)
  expect(deletes.archiveTrustRequest).toBeNull()
})

// Race: a whole delete can take minutes, and the ones in line must not be held or forgotten meanwhile.
it('goes on with every waiting delete once the project is trusted, before any delete ends', async () => {
  const trusted = { ui: { trustedOrcaHooks: { 'repo-1': { all: { approvedAt: 1 } } } } }
  await pressAll(row, second, third)
  await settle(() => void deletes.approveArchiveTrust(true))
  await replyToLast('repo.hooks', SCRIPT)
  await replyToLast('ui.mutateOrcaHookTrust', trusted)
  for (let waiting = 0; waiting < 2; waiting++) {
    await replyToLast('repo.hooks', SCRIPT)
    await replyToLast('ui.get', trusted)
  }
  expect(deleted()).toMatchObject([
    { worktree: 'id:repo-1::/w/feature' },
    { worktree: 'id:repo-1::/w/second' },
    { worktree: 'id:repo-1::/w/third' }
  ])
  expect(sent().filter((method) => method === 'repo.hooks')).toHaveLength(6)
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
  expect(fake.requests[4].args[1]).toMatchObject({ runHooks: true, approvedArchiveHash: 'hash-1' })
})

it.each([
  ['a project-wide approval', { all: { approvedAt: 1 } }, undefined],
  ['an approved version', { archive: { contentHash: 'hash-1', approvedAt: 1 } }, 'hash-1']
])("keeps %s on the computer's own page", async (_case, saved, approvedArchiveHash) => {
  await pressDelete()
  await reply(0, SCRIPT)
  await reply(1, { ui: { trustedOrcaHooks: { 'repo-1': saved } } })
  expect(sent()).toEqual(['repo.hooks', 'ui.get', 'worktree.rm'])
  expect(fake.requests[2].args[1]).toEqual({
    worktree: 'id:repo-1::/w/feature',
    force: true,
    runHooks: true,
    approvedArchiveHash
  })
})

// Security: a script that appears after "no script" was read has not been approved.
it.each([
  ['names "no script" when there was none', {}, EMPTY_ORCA_HOOK_CONTENT_HASH],
  ['names nothing once every version is trusted', { all: { approvedAt: 1 } }, undefined]
])('%s', async (_case, saved, approvedArchiveHash) => {
  await pressDelete()
  await reply(0, { archiveTrust: null })
  await reply(1, { ui: { trustedOrcaHooks: { 'repo-1': saved } } })
  expect(fake.requests[2].args.slice(0, 2)).toEqual([
    'worktree.rm',
    { worktree: 'id:repo-1::/w/feature', force: true, runHooks: true, approvedArchiveHash }
  ])
})

it('still deletes a workspace without a script when saved trust cannot be read', async () => {
  await pressDelete()
  await reply(0, { archiveTrust: null })
  await settle(() => fake.requests[1].reject(new Error('timed out')))
  expect(fake.requests[2].args[1]).toMatchObject({
    runHooks: true,
    approvedArchiveHash: EMPTY_ORCA_HOOK_CONTENT_HASH
  })
})

// Security: the computer compares this hash with the script it is about to run.
it.each([
  ['the approved version', false, 'hash-1'],
  ['no version once every later one is trusted', true, undefined]
])('names %s in the delete', async (_case, alwaysTrust, approvedArchiveHash) => {
  await pressDelete({ ...row, worktreeInstanceId: 'seen' })
  await reply(0, SCRIPT)
  await reply(1, { ui: { trustedOrcaHooks: {} } })
  await settle(() => void deletes.approveArchiveTrust(alwaysTrust))
  await reply(2, SCRIPT)
  if (alwaysTrust) {
    await reply(3, { ui: { trustedOrcaHooks: {} } })
  }
  expect(sent().at(-1)).toBe('worktree.rm')
  expect(fake.requests.at(-1)?.args[1]).toEqual({
    worktree: 'id:repo-1::/w/feature',
    worktreeInstanceId: 'seen',
    force: true,
    runHooks: true,
    approvedArchiveHash
  })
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
  [
    'is gone',
    async () => {
      await reply(2, { archiveTrust: null })
      await reply(3, { ui: { trustedOrcaHooks: {} } })
    }
  ],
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
    expect(sent()).not.toContain('worktree.rm')
    expect(listed()).toEqual([row])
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

// Data loss: the VM's other workspace can go between the refusal and Delete on its message.
it('asks first when deleting despite its script now takes a cloud VM along', async () => {
  const last = { ...row, recipeEnvironment: { name: 'Dev', destroys: true } }
  await pressDelete(last)
  await reply(0, { archiveTrust: null })
  await reply(1, { ui: { trustedOrcaHooks: {} } })
  await refuseForScript(2)
  const failure = deletes.deleteFailure
  await settle(() => failure && void deletes.deleteDespiteArchiveHookFailure(failure))
  expect(sent().slice(3)).toEqual(['worktree.list'])
  await reply(3, { worktrees: [{ id: row.worktreeId }] })
  expect(askedAbout).toEqual(last)
  expect(sent()).toHaveLength(4)

  const asked = mountFixture<Worktree>(Object(askedAbout))
  await settle(() => void deletes.handleDeleteWorktree(asked, true))
  await reply(4, { archiveTrust: null })
  await reply(5, { ui: { trustedOrcaHooks: {} } })
  expect(sent().slice(4)).toEqual(['repo.hooks', 'ui.get', 'worktree.rm'])
})
