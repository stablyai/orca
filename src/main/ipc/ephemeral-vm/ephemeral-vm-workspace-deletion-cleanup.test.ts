import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import {
  listEphemeralVmRuntimes,
  upsertEphemeralVmRuntime
} from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import type {
  EphemeralVmCleanupOwner,
  EphemeralVmRuntimeRecord,
  EphemeralVmWorkspaceDeletion
} from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { addManagedOrcadEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-managed-orcad-store'
import { resolveEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  closeEnvironmentStore,
  useInlineEnvironmentStoreForCli
} from '../../../shared/remote-runtime/host-store/runtime-environment-store-worker-client'
import { encodePairingOffer } from '../../../shared/remote-runtime/pairing/pairing'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { Store } from '../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  makeRepo
} from '../../persistence/persistence-test-harness'
import type { IpcHandleListener } from '../lazy-ipc-handle-group'
import { registerEphemeralVmRuntimeHandlers } from './ephemeral-vm-runtime-handlers'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { PROJECT_RUNTIME_METHODS } from '../../runtime/rpc/methods/projects/project-runtime-rpc-methods'
import { WORKTREE_CATALOG_METHODS } from '../../runtime/rpc/methods/workspaces/worktree-catalog-methods'

const environment = vi.hoisted(() => ({
  userDataPath: '',
  list: vi.fn<
    (
      registry: unknown,
      selector: string,
      method: string,
      params: unknown
    ) => Promise<RuntimeRpcResponse<unknown>>
  >()
}))

vi.mock('electron', () => ({
  app: { getPath: () => environment.userDataPath },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {}
}))
vi.mock('../runtime-environments/requests/runtime-environment-transport-routing', () => ({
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
  },
  options: Pick<EphemeralVmRuntimeRecord, 'fromVmShortcut'> & {
    status?: EphemeralVmRuntimeRecord['status']
  } = {},
  projectRoot = '/workspace/a'
): void {
  const connection = {
    type: 'ssh' as const,
    projectRoot: checkout === 'provisioned-root' ? projectRoot : '/workspace',
    target: { label: 'VM', host: 'vm.example.invalid', port: 22, username: 'dev' }
  }
  upsertEphemeralVmRuntime(environment.userDataPath, {
    id: 'vm',
    repoId: 'project',
    recipeId: 'dev',
    recipe: {
      id: 'dev',
      name: 'Dev',
      create: 'create',
      destroy: 'echo destroyed > destroyed.txt',
      ...(checkout === 'provisioned-root' ? { checkoutMode: checkout } : {})
    },
    workspaceId: checkout === 'provisioned-root' ? `repo::${projectRoot}` : A,
    ...server,
    status: 'running',
    ...options,
    cleanupStatus: 'not_started',
    createdAt: 1,
    updatedAt: 1,
    recipeResult:
      checkout === 'worktree'
        ? { schemaVersion: 1, connection }
        : { schemaVersion: 2, checkoutMode: checkout, connection }
  })
}

function vmLists(ids: string[], truncated = false): void {
  environment.list.mockResolvedValueOnce({
    id: '1',
    ok: true,
    result: {
      truncated,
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

async function seedManagedEnvironment(id: string): Promise<void> {
  await addManagedOrcadEnvironment(environment.userDataPath, {
    id,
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
}

it('asks the managed server of a VM recorded only by its SSH target', async () => {
  seedVm('worktree', { sshTargetId: 'runtime-ssh-vm' })
  await seedManagedEnvironment('managed')
  vmLists([B])
  expect(await cleanup({ workspaceId: A })).toEqual({ destroyed: false, owner: B })
  expect(listEphemeralVmRuntimes(environment.userDataPath)[0]?.runtimeEnvironmentId).toBe('managed')
  seedVm('worktree', { sshTargetId: 'runtime-ssh-vm' })
  vmLists([])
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
  { cause: 'lists them incompletely', list: () => vmLists([], true), pairingRevision: 1 },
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
])('destroys without asking the VM for $cause', async ({ checkout, deletion }) => {
  seedVm(checkout)
  expect(await cleanup(deletion)).toMatchObject({ destroyed: true })
  expect(environment.list).not.toHaveBeenCalled()
})

const shortcutRoot = { workspaceId: A, shortcutRoot: true } satisfies EphemeralVmWorkspaceDeletion
const pairedOwner = { workspaceId: A, pairingRevision: 1 }

function shortcutInventory(
  worktrees: { id: string; isMainWorktree?: boolean }[],
  authoritative = true,
  sourceRepoIds = ['repo'],
  verifiedNow = true
): void {
  for (const result of [
    { projects: [{ sourceRepoIds }] },
    {
      repoId: 'repo',
      authoritative,
      ...(verifiedNow ? { verifiedNow: true } : {}),
      source: 'git',
      worktrees
    }
  ]) {
    environment.list.mockResolvedValueOnce({
      id: '1',
      ok: true,
      result,
      _meta: { runtimeId: 'env' }
    })
  }
}

it('keeps a shortcut VM with a second checkout missing from the desktop and permits a fresh retry', async () => {
  seedVm('provisioned-root', undefined, { fromVmShortcut: true })
  const primary = { id: A, isMainWorktree: true }
  shortcutInventory([primary, { id: B }])
  await expect(cleanup(shortcutRoot, pairedOwner)).rejects.toThrow('checkout inventory changed')
  expect(existsSync(join(root, 'destroyed.txt'))).toBe(false)

  shortcutInventory([primary])
  expect(await cleanup(shortcutRoot, pairedOwner)).toEqual({ destroyed: true, owner: A })
})

it('keeps a dirty checkout added out of band after the guest cached its worktree list', async () => {
  const guestRepo = join(realpathSync(root), 'guest')
  mkdirSync(guestRepo)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: guestRepo })
  git('init', '-q')
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'init'
  )
  const guestStore = createSqliteTestStore(Store, {
    dataFile: join(root, 'guest-profile', 'data.json')
  })
  guestStore.addRepo(makeRepo({ id: 'repo', path: guestRepo, executionHostId: 'local' }))
  const dispatcher = new RpcDispatcher({
    runtime: new OrcaRuntimeService(guestStore),
    methods: [...PROJECT_RUNTIME_METHODS, ...WORKTREE_CATALOG_METHODS]
  })
  const guestCall = (method: string, params: unknown) =>
    dispatcher.dispatch({ id: 'guest', authToken: 'test', method, params })
  const workspaceId = `repo::${guestRepo}`
  expect(await guestCall('worktree.detectedList', { repo: 'id:repo' })).toMatchObject({
    ok: true,
    result: { authoritative: true, worktrees: [{ id: workspaceId }] }
  })

  const extra = join(root, 'extra')
  git('worktree', 'add', '-qb', 'out-of-band', extra)
  const dirtyFile = join(extra, 'unsaved.txt')
  writeFileSync(dirtyFile, 'local work')
  seedVm('provisioned-root', undefined, { fromVmShortcut: true }, guestRepo)
  await seedManagedEnvironment('env')
  environment.list.mockImplementation(async (_registry, selector, method, params) => {
    await resolveEnvironment(environment.userDataPath, selector)
    return guestCall(method, params)
  })
  await expect(
    cleanup({ workspaceId, shortcutRoot: true }, { workspaceId, pairingRevision: 1 })
  ).rejects.toThrow('checkout inventory changed')
  expect(existsSync(dirtyFile)).toBe(true)
  expect(existsSync(join(root, 'destroyed.txt'))).toBe(false)

  git('worktree', 'remove', '--force', extra)
  expect(
    await cleanup({ workspaceId, shortcutRoot: true }, { workspaceId, pairingRevision: 1 })
  ).toEqual({ destroyed: true, owner: workspaceId })
})

it.each([
  {
    name: 'a non-authoritative checkout scan',
    options: { fromVmShortcut: true } as const,
    inventory: () => shortcutInventory([{ id: A, isMainWorktree: true }], false),
    error: 'couldn’t verify the VM’s workspaces'
  },
  {
    name: 'an older guest that does not confirm a fresh scan',
    options: { fromVmShortcut: true } as const,
    inventory: () => shortcutInventory([{ id: A, isMainWorktree: true }], true, ['repo'], false),
    error: 'couldn’t verify the VM’s workspaces'
  },
  {
    name: 'an unavailable guest',
    options: { fromVmShortcut: true } as const,
    inventory: () => environment.list.mockRejectedValueOnce(new Error('unreachable')),
    error: 'couldn’t verify the VM’s workspaces'
  },
  {
    name: 'another registered repository',
    options: { fromVmShortcut: true } as const,
    inventory: () => shortcutInventory([{ id: A, isMainWorktree: true }], true, ['repo', 'other']),
    error: 'project inventory changed'
  },
  {
    name: 'an asleep VM',
    options: { fromVmShortcut: true, status: 'suspended' } as const,
    inventory: () => {},
    error: 'Open its workspace to wake it'
  },
  {
    name: 'a legacy root with a destroy recipe',
    options: {},
    inventory: () => {},
    error: 'couldn’t verify ownership'
  }
])('does not destroy a shortcut root with $name', async ({ options, inventory, error }) => {
  seedVm('provisioned-root', undefined, options)
  inventory()
  await expect(cleanup(shortcutRoot, pairedOwner)).rejects.toThrow(error)
  expect(existsSync(join(root, 'destroyed.txt'))).toBe(false)
})

it('keeps a shortcut VM when another recipe claims the same guest', async () => {
  seedVm('provisioned-root', undefined, { fromVmShortcut: true })
  const [owner] = listEphemeralVmRuntimes(environment.userDataPath)
  upsertEphemeralVmRuntime(environment.userDataPath, { ...owner, id: 'other-owner' })
  await expect(cleanup(shortcutRoot, pairedOwner)).rejects.toThrow('couldn’t verify ownership')
  expect(existsSync(join(root, 'destroyed.txt'))).toBe(false)
})
