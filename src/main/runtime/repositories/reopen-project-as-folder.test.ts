import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { addLocalRepoFromPath } from '../../ipc/repos/local-repo-registration'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../orca-runtime'
import { RpcDispatcher } from '../rpc/dispatcher'
import { FILE_METHODS } from '../rpc/methods/files/files'
import { REPO_METHODS } from '../rpc/methods/projects/repo'
import { TERMINAL_METHODS } from '../rpc/methods/terminal/terminal'

let sandbox: string

beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-reopen-folder-')))
})

afterEach(async () => {
  await closeTestStores()
  await rm(sandbox, { recursive: true, force: true, maxRetries: 3 })
})

it.each(['desktop', 'runtime'])(
  'reopens the primary workspace after the checkout moves inside it (%s)',
  async (entryPoint) => {
    if (entryPoint === 'runtime') {
      await gitExecFileAsync(['init'], { cwd: sandbox })
    }
    const project = join(sandbox, 'project')
    const child = join(project, 'tool')
    await mkdir(child, { recursive: true })
    await gitExecFileAsync(['init'], { cwd: project })
    await writeFile(join(project, 'project-notes.txt'), 'Outer folder notes')

    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
    const runtime = new OrcaRuntimeService(store)
    const dispatcher = new RpcDispatcher({
      runtime,
      methods: [...REPO_METHODS, ...FILE_METHODS, ...TERMINAL_METHODS]
    })
    const call = (method: string, params: object) =>
      dispatcher.dispatch({ id: 'request', authToken: 'test', method, params })
    const open = async (kind: 'git' | 'folder') => {
      if (entryPoint === 'desktop') {
        const result = await addLocalRepoFromPath(store, project, kind)
        if ('error' in result) {
          throw new Error(result.error)
        }
      } else {
        expect(await call('repo.add', { path: project, kind })).toMatchObject({ ok: true })
      }
      expect(store.getRepos()).toHaveLength(1)
      const [repo] = store.getRepos()
      return repo
    }

    const repo = await open('git')
    const worktreeId = `${repo.id}::${repo.path}`
    const worktree = `id:${worktreeId}`
    const linkedWorktreeId = `${repo.id}::${join(sandbox, 'linked-checkout')}`
    store.setWorktreeMeta({ id: worktreeId, hostId: 'local' }, { instanceId: 'existing-workspace' })
    store.setWorktreeMeta(
      { id: linkedWorktreeId, hostId: 'local' },
      { instanceId: 'linked-workspace' }
    )

    const headPath = join(project, '.git', 'HEAD')
    const savedHeadPath = join(sandbox, 'head')
    await rename(headPath, savedHeadPath)
    expect(await open('folder')).toMatchObject({ id: repo.id, kind: 'git' })
    await rename(savedHeadPath, headPath)
    await rename(join(project, '.git'), join(child, '.git'))

    expect(await open('folder')).toMatchObject({ id: repo.id, path: repo.path, kind: 'folder' })
    expect(store.getWorktreeMeta(worktreeId)?.instanceId).toBe('existing-workspace')
    expect(
      await runtime.teardownMissingManagedWorktreeTerminals(
        `id:${repo.id}`,
        [linkedWorktreeId],
        null
      )
    ).toEqual({
      stoppedWorktreeIds: []
    })
    expect(store.getWorktreeMeta(linkedWorktreeId)?.instanceId).toBe('linked-workspace')
    expect(await call('files.readDir', { worktree, relativePath: '' })).toMatchObject({
      ok: true,
      result: [
        expect.objectContaining({ name: 'tool' }),
        expect.objectContaining({ name: 'project-notes.txt' })
      ]
    })

    const spawnedAt: (string | undefined)[] = []
    runtime.setPtyController({
      spawn: async ({ cwd }) => {
        spawnedAt.push(cwd)
        return { id: 'reopened-terminal' }
      },
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    })
    expect(await call('terminal.create', { worktree })).toMatchObject({
      ok: true,
      result: { terminal: { worktreeId } }
    })
    expect(spawnedAt).toEqual([repo.path])
  }
)
