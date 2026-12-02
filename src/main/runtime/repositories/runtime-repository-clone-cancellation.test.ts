import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { Repo } from '../../../shared/repository/repo-types'
import { RuntimeRepositoryCloneController } from './runtime-repository-clone-controller'
import { RepositoryCloneCancelled } from './repository-clone-operations'

it('stops the owning device’s stalled Git clone before releasing its destination', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'orca-cancel-clone-'))
  const target = join(parent, 'incoming')
  const sibling = join(parent, 'existing')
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

    // Cancel a queued attempt without releasing the path that the original Git still owns.
    const queued = controller.cloneForDevice('phone-b', 'clone-b', url, parent, 'incoming')
    const queuedOutcome = queued.catch((error: unknown) => error)
    await expect(controller.cancelForDevice('phone-b', 'clone-b')).resolves.toBe(true)
    expect(await queuedOutcome).toBeInstanceOf(RepositoryCloneCancelled)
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
}, 20_000)
