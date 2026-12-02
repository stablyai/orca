import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import type * as GitExecFile from '../../git/command-runner/git-exec-file'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { Repo } from '../../../shared/repository/repo-types'
import { RuntimeRepositoryCloneController } from './runtime-repository-clone-controller'
import { RepositoryCloneCancelled, RepositoryCloneOperations } from './repository-clone-operations'

vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const fs = await importOriginal()
  return { ...fs, rm: vi.fn(fs.rm) }
})
vi.mock(import('../../git/command-runner/git-exec-file'), async (importOriginal) => {
  const mod = await importOriginal()
  return { ...mod, gitExecFileAsync: vi.fn(mod.gitExecFileAsync) }
})
const { rm: realRm } = await vi.importActual<typeof FsPromises>('node:fs/promises')
const { gitExecFileAsync: realGitExecFileAsync } = await vi.importActual<typeof GitExecFile>(
  '../../git/command-runner/git-exec-file'
)

function createCloneController(parent: string) {
  const repos: Repo[] = []
  const rawStore = {
    getRepos: () => repos,
    getRepo: (id: string) => repos.find((repo) => repo.id === id),
    addRepo: (repo: Repo) => repos.push(repo),
    getSettings: () => ({ workspaceDir: join(parent, 'workspaces'), nestWorkspaces: false })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only clone registration is persisted in this fixture.
  const store = rawStore as unknown as RuntimeStore
  const controller = new RuntimeRepositoryCloneController({
    getStore: () => store,
    invalidateResolvedWorktrees: () => {},
    invalidateWorktreeScan: () => {},
    notifyReposChanged: () => {}
  })
  return { controller, repos }
}

it('stops the owning device’s stalled Git clone before releasing its destination', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'orca-cancel-clone-'))
  const target = join(parent, 'incoming')
  const sibling = join(parent, 'existing')
  const { controller, repos } = createCloneController(parent)
  let start!: () => void
  const started = new Promise<void>((resolve) => {
    start = resolve
  })
  let stop!: () => void
  const stopped = new Promise<void>((resolve) => {
    stop = resolve
  })
  const server = createServer((_request, response) => {
    response.once('close', stop)
    start()
  })
  try {
    await mkdir(sibling)
    await writeFile(join(sibling, 'keep'), 'existing data')
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected a TCP test server')
    }
    const url = `http://127.0.0.1:${address.port}/repository.git`
    const attempt = controller.cloneForDevice('phone-a', 'clone-a', url, parent, 'incoming')
    const cloneOutcome = attempt.catch((error: unknown) => error)
    await Promise.race([
      started,
      cloneOutcome.then((outcome) => {
        throw outcome
      })
    ])
    await expect(controller.cancelForDevice('phone-b', 'clone-a')).resolves.toBe(false)
    await expect(stat(target)).resolves.toBeDefined()

    await expect(controller.cancelForDevice('phone-a', 'clone-a')).resolves.toBe(true)
    expect(await cloneOutcome).toBeInstanceOf(RepositoryCloneCancelled)
    await stopped
    await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(join(sibling, 'keep'), 'utf8')).resolves.toBe('existing data')
    expect(repos).toEqual([])

    const source = join(parent, 'source.git')
    await gitExecFileAsync(['init', '--bare', source], { cwd: parent, hostGit: true })
    const repo = await controller.cloneForDevice('phone-a', 'retry-a', source, parent, 'incoming')
    expect(repo.path).toBe(target)
    expect(repos.map((registered) => registered.id)).toEqual([repo.id])
    await expect(controller.cancelForDevice('phone-a', 'retry-a')).resolves.toBe(false)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(parent, { recursive: true, force: true })
  }
})

it('keeps a path reserved after cancelling a waiter behind the active clone', async () => {
  const operations = new RepositoryCloneOperations()
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const order: string[] = []
  const active = operations.runAtPath('incoming', async () => {
    started.resolve()
    await finish.promise
    order.push('active finished')
  })
  try {
    await started.promise
    const queuedOutcome = operations
      .run('phone-b', 'clone-b', ({ signal }) =>
        operations.runAtPath('incoming', async () => order.push('cancelled started'), signal)
      )
      .catch((error: unknown) => error)
    await expect(operations.cancel('phone-b', 'clone-b')).resolves.toBe(true)
    expect(await queuedOutcome).toBeInstanceOf(RepositoryCloneCancelled)

    const next = operations.runAtPath('incoming', async () => order.push('next started'))
    await operations.runAtPath('another destination', async () => order.push('other started'))
    finish.resolve()
    await Promise.all([active, next])
    expect(order).toEqual(['other started', 'active finished', 'next started'])
  } finally {
    finish.resolve()
  }
})

it('reports a Git failure when cancel arrives during failed clone cleanup', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'orca-failed-clone-'))
  const target = join(parent, 'incoming')
  const { controller } = createCloneController(parent)
  const startedCleanup = Promise.withResolvers<void>()
  const finishCleanup = Promise.withResolvers<void>()
  vi.mocked(rm).mockImplementation(async (path, options) => {
    if (path !== target) {
      return realRm(path, options)
    }
    startedCleanup.resolve()
    await finishCleanup.promise
    throw Object.assign(new Error('Could not remove the checkout'), { code: 'EACCES' })
  })
  try {
    const outcome = controller
      .cloneForDevice('phone', 'clone', join(parent, 'missing.git'), parent, 'incoming')
      .catch((error: unknown) => error)
    await Promise.race([
      startedCleanup.promise,
      outcome.then((error) => {
        throw error
      })
    ])

    const cancel = controller.cancelForDevice('phone', 'clone')
    finishCleanup.resolve()
    await expect(cancel).resolves.toBe(false)
    expect(await outcome).toMatchObject({ message: expect.stringMatching(/^Clone failed: /) })
  } finally {
    finishCleanup.resolve()
    vi.mocked(rm).mockImplementation(realRm)
    await realRm(parent, { recursive: true, force: true })
  }
})

it('refuses to delete a pre-existing directory when a cancellable clone races with it', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'orca-existing-dir-'))
  const existing = join(parent, 'incoming')
  const { controller, repos } = createCloneController(parent)
  try {
    await mkdir(existing)
    await writeFile(join(existing, 'keep'), 'pre-existing data')
    await expect(
      controller.cloneForDevice('phone', 'clone', join(parent, 'missing.git'), parent, 'incoming')
    ).rejects.toThrow(/already exists/)
    await expect(readFile(join(existing, 'keep'), 'utf8')).resolves.toBe('pre-existing data')
    expect(repos).toEqual([])
  } finally {
    await realRm(parent, { recursive: true, force: true })
  }
})

it('waits for verified Git termination before cleaning up a cancelled clone', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'orca-term-wait-'))
  const target = join(parent, 'incoming')
  const { controller } = createCloneController(parent)
  const startedGit = Promise.withResolvers<void>()
  const childTerminated = Promise.withResolvers<void>()
  const cleanupStarted = Promise.withResolvers<void>()
  let terminatedYet = false
  let cleanedBeforeTermination = false
  vi.mocked(gitExecFileAsync).mockImplementation(async (_args, options) => {
    options.observeChildTermination?.(childTerminated.promise, true)
    startedGit.resolve()
    await new Promise<void>((resolve) => {
      options.signal?.addEventListener('abort', () => resolve(), { once: true })
    })
    throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
  })
  vi.mocked(rm).mockImplementation(async (path, options) => {
    if (path === target) {
      cleanedBeforeTermination = !terminatedYet
      cleanupStarted.resolve()
    }
    return realRm(path, options)
  })
  try {
    const cloneOutcome = controller
      .cloneForDevice('phone', 'clone', 'https://example.invalid/repo.git', parent, 'incoming')
      .catch((error: unknown) => error)
    await startedGit.promise

    const cancel = controller.cancelForDevice('phone', 'clone')
    // Flush microtasks so an unguarded cleanup would already have fired while termination is pending.
    await Promise.resolve()
    await Promise.resolve()
    await expect(stat(target)).resolves.toBeDefined()

    terminatedYet = true
    childTerminated.resolve()
    await cleanupStarted.promise
    await expect(cancel).resolves.toBe(true)
    expect(cleanedBeforeTermination).toBe(false)
    expect(await cloneOutcome).toBeInstanceOf(RepositoryCloneCancelled)
    await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    childTerminated.resolve()
    vi.mocked(gitExecFileAsync).mockImplementation(realGitExecFileAsync)
    vi.mocked(rm).mockImplementation(realRm)
    await realRm(parent, { recursive: true, force: true })
  }
})
