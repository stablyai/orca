import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../orca-runtime'
import type { RpcRequest } from '../rpc/core'
import { RpcDispatcher } from '../rpc/dispatcher'
import { REPO_METHODS } from '../rpc/methods/projects/repo'
import { simulateWslHostDrive } from '../terminal/launch/wsl-host-drive-test-harness'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const { wslHostDriveMountInfo } = await import('../terminal/launch/wsl-host-drive-test-harness')
  const readFile = (...args: Parameters<typeof actual.readFile>) =>
    args[0] === '/proc/self/mountinfo'
      ? Promise.resolve(wslHostDriveMountInfo.text)
      : actual.readFile(...args)
  return { ...actual, default: { ...actual, readFile }, readFile }
})

// End to end on a simulated WSL host: the real guard, store and RPC methods.
describe('agents-only Windows-drive folder over RPC', () => {
  let sandbox: string
  let drive: string
  let restore: () => void
  let call: (method: string, params: RpcRequest['params']) => Promise<unknown>
  let store: Store

  beforeEach(async () => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-wsl-drive-rpc-')))
    drive = join(sandbox, 'mnt-c')
    const project = join(drive, 'app')
    await mkdir(project, { recursive: true })
    // A real checkout, so only the drive refusal can stop a folder-to-Git upgrade.
    await gitExecFileAsync(['init'], { cwd: project })
    restore = simulateWslHostDrive(drive)
    store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
    const dispatcher = new RpcDispatcher({
      runtime: new OrcaRuntimeService(store),
      methods: REPO_METHODS
    })
    call = (method, params) =>
      dispatcher.dispatch({ id: 'request', authToken: 'test', method, params })
  })

  afterEach(async () => {
    restore()
    await closeTestStores()
    await rm(sandbox, { recursive: true, force: true, maxRetries: 3 })
  })

  const addFolder = async (allowWindowsDrive?: boolean) =>
    call('repo.add', {
      path: join(drive, 'app'),
      kind: 'folder',
      ...(allowWindowsDrive ? { allowWindowsDrive } : {})
    })

  it('registers the folder only with the explicit flag', async () => {
    expect(await addFolder()).toMatchObject({ ok: false })
    expect(store.getRepos()).toHaveLength(0)
    expect(await addFolder(true)).toMatchObject({ ok: true })
    expect(store.getRepos()).toMatchObject([{ path: join(drive, 'app'), kind: 'folder' }])
  })

  it('refuses a Git project there even with the flag', async () => {
    expect(
      await call('repo.add', { path: join(drive, 'app'), kind: 'git', allowWindowsDrive: true })
    ).toMatchObject({ ok: false })
    expect(store.getRepos()).toHaveLength(0)
  })

  it('never upgrades the folder to Git through repo.update', async () => {
    await addFolder(true)
    const [repo] = store.getRepos()
    expect(
      await call('repo.update', { repo: `id:${repo.id}`, updates: { kind: 'git' } })
    ).toMatchObject({ ok: false })
    expect(store.getRepos()[0]?.kind).toBe('folder')
  })

  it('never upgrades the folder to Git through projectHostSetup.update', async () => {
    await addFolder(true)
    const setup = store.getProjectHostSetups?.()[0]
    expect(setup).toBeDefined()
    expect(
      await call('projectHostSetup.update', { setupId: setup?.id, updates: { kind: 'git' } })
    ).toMatchObject({ ok: false })
    expect(store.getRepos()[0]?.kind).toBe('folder')
  })
})
