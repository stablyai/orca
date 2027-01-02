import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import {
  listEphemeralVmRuntimes,
  upsertEphemeralVmRuntime
} from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import type {
  EphemeralVmCleanupOwner,
  EphemeralVmRuntimeRecord,
  EphemeralVmWorkspaceDeletion
} from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { addManagedOrcadEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-managed-orcad-store'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import {
  closeEnvironmentStore,
  useInlineEnvironmentStoreForCli
} from '#shared/remote-runtime/host-store/runtime-environment-store-worker-client'
import { encodePairingOffer } from '#shared/remote-runtime/pairing/pairing'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import { vmCommitsOnRemotes } from '../../ephemeral-vm/vm-commit-reachability'
import { recipeWorkspaceRemovalRouting } from '../../ephemeral-vm/workspace-removal'
import { git } from '../../git/worktrees/catalog/core-worktree-repo.test-fixture'
import { Store } from '../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  makeRepo
} from '../../persistence/persistence-test-harness'
import type { IpcHandleListener } from '../lazy-ipc-handle-group'
import { registerEphemeralVmRuntimeHandlers } from './ephemeral-vm-runtime-handlers'

const environment = vi.hoisted(() => ({
  userDataPath: '',
  list: vi.fn<(root: string, selector: string) => Promise<RuntimeRpcResponse<unknown>>>()
}))

vi.mock('#shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => environment.userDataPath })
}))
vi.mock('../../runtime/environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: environment.list
}))

const A = 'repo::/workspace/a'
const B = 'repo::/workspace/b'
let root: string
let handlers: Map<string, IpcHandleListener>

beforeAll(() => useInlineEnvironmentStoreForCli())
afterAll(() => closeEnvironmentStore())

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-vm-workspace-deletion-'))
  environment.userDataPath = join(root, 'profile')
  environment.list.mockReset()
  const store = createSqliteTestStore(Store, { dataFile: join(root, 'profile', 'data.json') })
  store.addRepo(makeRepo({ id: 'project', path: root, executionHostId: 'local' }))
  handlers = new Map()
  registerEphemeralVmRuntimeHandlers(store, {
    handle: (channel, listener) => void handlers.set(channel, listener)
  })
})

afterEach(async () => {
  await closeTestStores()
  await removeTempDirs([root])
})

function seedVm(
  checkout: 'worktree' | 'provisioned-root' = 'worktree',
  server: Pick<EphemeralVmRuntimeRecord, 'runtimeEnvironmentId' | 'sshTargetId'> = {
    runtimeEnvironmentId: 'env'
  }
): void {
  const connection = {
    type: 'ssh' as const,
    projectRoot: '/workspace',
    target: { label: 'VM', host: 'vm.example.invalid', port: 22, username: 'dev' }
  }
  upsertEphemeralVmRuntime(environment.userDataPath, {
    id: 'vm',
    repoId: 'project',
    recipeId: 'dev',
    recipe: { id: 'dev', name: 'Dev', create: 'create', destroy: 'echo destroyed > destroyed.txt' },
    workspaceId: A,
    ...server,
    status: 'running',
    cleanupStatus: 'not_started',
    createdAt: 1,
    updatedAt: 1,
    recipeResult:
      checkout === 'worktree'
        ? { schemaVersion: 1, connection }
        : { schemaVersion: 2, checkoutMode: checkout, connection }
  })
}

function vmLists(ids: string[], { truncated = false, commitsOnRemotes = true } = {}): void {
  environment.list.mockResolvedValueOnce({
    id: '1',
    ok: true,
    result: {
      truncated,
      ...(commitsOnRemotes && { vmCommitsOnRemotes: true }),
      worktrees: [{ id: 'repo::/workspace', isMainWorktree: true }, ...ids.map((id) => ({ id }))]
    },
    _meta: { runtimeId: 'env' }
  })
}

async function cleanup(deletion?: EphemeralVmWorkspaceDeletion, owner?: EphemeralVmCleanupOwner) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the cleanup handler never reads its event.
  await handlers.get('ephemeralVm:cleanup')?.({} as never, { runtimeId: 'vm', deletion, owner })
  return {
    destroyed: existsSync(join(root, 'destroyed.txt')),
    owner: listEphemeralVmRuntimes(environment.userDataPath)[0]?.workspaceId
  }
}

it('destroys a VM only when its last workspace is deleted, whichever created it', async () => {
  seedVm()
  vmLists([B])
  expect(await cleanup({ workspaceId: A })).toEqual({ destroyed: false, owner: B })
  vmLists([])
  expect(await cleanup({ workspaceId: B })).toMatchObject({ destroyed: true })
})

it('keeps a recovery commit discovered during another deletion and on retry', async () => {
  seedVm()
  environment.list.mockImplementationOnce(async () => {
    await cleanup({ workspaceId: A, keepForCommitRecovery: true })
    return {
      id: '1',
      ok: true,
      result: {
        vmCommitsOnRemotes: true,
        worktrees: [{ id: 'repo::/workspace', isMainWorktree: true }]
      },
      _meta: { runtimeId: 'env' }
    }
  })
  expect(await cleanup({ workspaceId: A })).toMatchObject({ destroyed: false })
  vmLists([])
  expect(await cleanup({ workspaceId: A })).toMatchObject({ destroyed: false })
  expect(await cleanup()).toMatchObject({ destroyed: true })
})

it('keeps the VM until a branch left by an earlier deletion is on a remote', async () => {
  seedVm()
  const repo = makeRepo({ id: 'repo', path: root })
  const checkout = join(root, 'topic')
  git(root, ['init', '-q'])
  git(root, ['commit', '--allow-empty', '-m', 'base'])
  git(root, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  git(root, ['worktree', 'add', '-q', '-b', 'topic', checkout])
  git(checkout, ['commit', '--allow-empty', '-m', 'local only'])
  git(root, ['worktree', 'remove', checkout])
  vmLists([B])
  expect(await cleanup({ workspaceId: A })).toEqual({ destroyed: false, owner: B })

  const deleteLast = async () => {
    vmLists([], { commitsOnRemotes: await vmCommitsOnRemotes([repo], repo.id) })
    return cleanup({ workspaceId: B })
  }
  expect(await deleteLast()).toMatchObject({ destroyed: false })
  // A tag can be the sole holder of a detached commit after worktree removal.
  git(root, ['tag', 'saved', 'topic'])
  git(root, ['update-ref', 'refs/heads/topic', 'HEAD'])
  expect(await deleteLast()).toMatchObject({ destroyed: false })
  git(root, ['update-ref', 'refs/remotes/origin/topic', 'refs/tags/saved'])
  expect(await deleteLast()).toMatchObject({ destroyed: true })
})

it('allows a downloaded release off every branch but protects a local tag at the same name', async () => {
  git(root, ['init', '-q'])
  git(root, ['commit', '--allow-empty', '-m', 'base'])
  const release = git(root, ['commit-tree', 'HEAD^{tree}', '-m', 'release'])
  git(root, ['tag', '-a', 'v1', release, '-m', 'release'])
  const clone = join(root, 'clone')
  git(root, ['clone', '-q', '--no-local', root, clone])
  const repo = makeRepo({ id: 'repo', path: clone })
  const review = git(clone, ['commit-tree', 'HEAD^{tree}', '-m', 'review'])
  git(clone, ['update-ref', 'refs/orca/pull/origin/1', review])
  git(clone, ['update-ref', 'refs/orca/merge-requests/origin/2', review])
  expect(git(clone, ['rev-parse', 'refs/tags/v1^{}'])).toBe(release)
  expect(await vmCommitsOnRemotes([repo], repo.id)).toBe(true)

  git(clone, ['update-ref', 'refs/tags/v1', review])
  expect(await vmCommitsOnRemotes([repo], repo.id)).toBe(false)
})

it('asks the managed server of a VM recorded only by its SSH target', async () => {
  seedVm('worktree', { sshTargetId: 'runtime-ssh-vm' })
  await addManagedOrcadEnvironment(environment.userDataPath, {
    id: 'managed',
    name: 'VM',
    pairingCode: encodePairingOffer({
      v: 2,
      endpoint: 'ws://127.0.0.1:41000/runtime',
      publicKeyB64: Buffer.alloc(32, 1).toString('base64'),
      deviceToken: 'token'
    }),
    orcadDeployment: {
      sshTargetId: 'runtime-ssh-vm',
      sshTargetGeneration: 1,
      localPort: 41000,
      remotePort: 6768
    }
  })
  vmLists([B])
  expect(await cleanup({ workspaceId: A })).toEqual({ destroyed: false, owner: B })
  expect(listEphemeralVmRuntimes(environment.userDataPath)[0]?.runtimeEnvironmentId).toBe('managed')
  seedVm('worktree', { sshTargetId: 'runtime-ssh-vm' })
  // Fails like the real call when the selector names no saved server, which kept a paid VM running.
  environment.list.mockImplementationOnce(async (_root, selector) => ({
    id: '1',
    ok: true,
    result: {
      worktrees: [{ id: 'repo::/workspace', isMainWorktree: true }],
      vmCommitsOnRemotes: true
    },
    _meta: { runtimeId: (await resolveEnvironment(environment.userDataPath, selector)).id }
  }))
  expect(await cleanup({ workspaceId: A })).toMatchObject({ destroyed: true })
})

it('keeps a VM that cannot list its workspaces and hands it to one the desktop shows', async () => {
  seedVm()
  environment.list.mockRejectedValueOnce(new Error('unreachable'))
  expect(await cleanup({ workspaceId: A, lastSeenWorkspaceId: B })).toEqual({
    destroyed: false,
    owner: B
  })
})

it.each([
  {
    cause: 'cannot list its workspaces',
    list: () => environment.list.mockRejectedValueOnce(new Error('unreachable')),
    pairingRevision: 1
  },
  {
    cause: 'lists them incompletely',
    list: () => vmLists([], { truncated: true }),
    pairingRevision: 1
  },
  { cause: 'was paired again', list: () => vmLists([]), pairingRevision: null }
])('keeps a VM that $cause when no other workspace is known', async ({ list, pairingRevision }) => {
  seedVm()
  list()
  expect(await cleanup({ workspaceId: A }, { workspaceId: A, pairingRevision })).toEqual({
    destroyed: false,
    owner: A
  })
})

it.each([
  { cause: 'a cleanup no workspace deletion started', checkout: 'worktree' as const },
  {
    cause: 'the deletion of its provisioned root',
    checkout: 'provisioned-root' as const,
    deletion: { workspaceId: A, lastSeenWorkspaceId: B }
  }
])('destroys despite a pending sibling removal for $cause', async ({ checkout, deletion }) => {
  seedVm(checkout)
  const finish = recipeWorkspaceRemovalRouting(() => environment.userDataPath).trackRelayed('env')
  try {
    expect(await cleanup(deletion)).toMatchObject({ destroyed: true })
  } finally {
    finish({ ok: true, result: { removed: true } })
  }
})
