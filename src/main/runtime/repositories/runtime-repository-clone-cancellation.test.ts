import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  getCanonicalClonePathLockKey,
  runWithClonePathLock,
  runWithResolvedClonePathLock
} from '../../git/repositories/cloning/clone-path-lock'
import {
  getStagingHostTag,
  pruneStaleStagedCloneTargets
} from '../../git/repositories/cloning/staged-clone-target'
import { execFileCaptureToTermination } from '../../git/command-runner/process-capture/exec-file-capture-to-termination'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import type * as GitExecFile from '../../git/command-runner/git-exec-file'
import { resolveCreatePathAlias } from '../../workspaces/creation/worktree-create-in-flight'
import type * as WorktreeCreateInFlight from '../../workspaces/creation/worktree-create-in-flight'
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
vi.mock(import('../../workspaces/creation/worktree-create-in-flight'), async (importOriginal) => {
  const mod = await importOriginal()
  return { ...mod, resolveCreatePathAlias: vi.fn(mod.resolveCreatePathAlias) }
})
const { rm: realRm, realpath: realRealpath } =
  await vi.importActual<typeof FsPromises>('node:fs/promises')
const { gitExecFileAsync: realGitExecFileAsync } = await vi.importActual<typeof GitExecFile>(
  '../../git/command-runner/git-exec-file'
)
const { resolveCreatePathAlias: realResolveCreatePathAlias } = await vi.importActual<
  typeof WorktreeCreateInFlight
>('../../workspaces/creation/worktree-create-in-flight')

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
    expect(
      (await readdir(parent)).filter(
        (entry) => entry.startsWith('.orca-clone-') && !entry.endsWith('.inflight')
      )
    ).toHaveLength(1)

    await expect(controller.cancelForDevice('phone-a', 'clone-a')).resolves.toBe(true)
    expect(await cloneOutcome).toBeInstanceOf(RepositoryCloneCancelled)
    await stopped
    await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await readdir(parent)).filter((entry) => entry.startsWith('.orca-clone-'))).toEqual([])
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
  const stagingPrefix = join(parent, '.orca-clone-')
  const { controller } = createCloneController(parent)
  const startedCleanup = Promise.withResolvers<void>()
  const finishCleanup = Promise.withResolvers<void>()
  vi.mocked(rm).mockImplementation(async (path, options) => {
    if (typeof path !== 'string' || !path.startsWith(stagingPrefix)) {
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
  const stagingPrefix = join(parent, '.orca-clone-')
  const { controller } = createCloneController(parent)
  const startedGit = Promise.withResolvers<void>()
  const childTerminated = Promise.withResolvers<void>()
  const cleanupStarted = Promise.withResolvers<void>()
  let terminatedYet = false
  let cleanedBeforeTermination = false
  vi.mocked(gitExecFileAsync).mockImplementation(async (_args, options) => {
    options.observeTreeTermination?.(childTerminated.promise)
    startedGit.resolve()
    await new Promise<void>((resolve) => {
      options.signal?.addEventListener('abort', () => resolve(), { once: true })
    })
    throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
  })
  vi.mocked(rm).mockImplementation(async (path, options) => {
    if (typeof path === 'string' && path.startsWith(stagingPrefix)) {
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
    expect(
      (await readdir(parent)).filter(
        (entry) => entry.startsWith('.orca-clone-') && !entry.endsWith('.inflight')
      )
    ).toHaveLength(1)

    terminatedYet = true
    childTerminated.resolve()
    await cleanupStarted.promise
    await expect(cancel).resolves.toBe(true)
    expect(cleanedBeforeTermination).toBe(false)
    expect(await cloneOutcome).toBeInstanceOf(RepositoryCloneCancelled)
    expect((await readdir(parent)).filter((entry) => entry.startsWith('.orca-clone-'))).toEqual([])
  } finally {
    childTerminated.resolve()
    vi.mocked(gitExecFileAsync).mockImplementation(realGitExecFileAsync)
    vi.mocked(rm).mockImplementation(realRm)
    await realRm(parent, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32')(
  'serializes desktop IPC clone path lock with runtime clones across symlink aliases',
  async () => {
    const parent = await mkdtemp(join(tmpdir(), 'orca-shared-lock-'))
    const realDest = join(parent, 'real')
    const aliasDest = join(parent, 'alias')
    await mkdir(realDest)
    await symlink(realDest, aliasDest)
    const { controller } = createCloneController(realDest)
    const mobileEntered = Promise.withResolvers<void>()
    const releaseMobile = Promise.withResolvers<void>()
    let desktopEnteredWhileMobileActive = false
    let mobileActive = false

    vi.mocked(gitExecFileAsync).mockImplementation(async (_args, options) => {
      mobileActive = true
      mobileEntered.resolve()
      await new Promise<void>((resolve) => {
        const done = () => resolve()
        void releaseMobile.promise.then(done)
        options.signal?.addEventListener('abort', done, { once: true })
      })
      mobileActive = false
      throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
    })

    try {
      const mobile = controller
        .cloneForDevice(
          'phone',
          'op-lock',
          'https://example.invalid/repo.git',
          realDest,
          'incoming'
        )
        .catch((error: unknown) => error)
      await mobileEntered.promise

      const aliasKey = await getCanonicalClonePathLockKey(join(aliasDest, 'incoming'))
      const desktop = runWithClonePathLock(aliasKey, async () => {
        desktopEnteredWhileMobileActive = mobileActive
      })
      await Promise.resolve()
      await Promise.resolve()

      releaseMobile.resolve()
      await expect(controller.cancelForDevice('phone', 'op-lock')).resolves.toBe(true)
      await Promise.all([mobile, desktop])
      expect(desktopEnteredWhileMobileActive).toBe(false)
    } finally {
      releaseMobile.resolve()
      vi.mocked(gitExecFileAsync).mockImplementation(realGitExecFileAsync)
      await realRm(parent, { recursive: true, force: true })
    }
  }
)

it('preserves independent files placed at destination during active clone cancellation and allows retry after failed staging cleanup', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'orca-isolated-staging-'))
  const target = join(parent, 'incoming')
  const stagingPrefix = join(parent, '.orca-clone-')
  const { controller, repos } = createCloneController(parent)
  const started = Promise.withResolvers<void>()

  vi.mocked(gitExecFileAsync).mockImplementation(async (_args, options) => {
    started.resolve()
    await new Promise<void>((resolve) => {
      options.signal?.addEventListener('abort', () => resolve(), { once: true })
    })
    throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
  })

  try {
    const attempt = controller
      .cloneForDevice('phone', 'op-stage', 'https://example.invalid/repo.git', parent, 'incoming')
      .catch((error: unknown) => error)
    await started.promise

    await mkdir(target, { recursive: true })
    await writeFile(join(target, 'independent.txt'), 'keep me')

    await expect(controller.cancelForDevice('phone', 'op-stage')).resolves.toBe(true)
    expect(await attempt).toBeInstanceOf(RepositoryCloneCancelled)
    await expect(readFile(join(target, 'independent.txt'), 'utf8')).resolves.toBe('keep me')
    await realRm(target, { recursive: true, force: true })

    // Simulate a strict cleanup failure on the staging dir; Retry must still succeed at target.
    const startedSecond = Promise.withResolvers<void>()
    vi.mocked(gitExecFileAsync).mockImplementationOnce(async (_args, options) => {
      startedSecond.resolve()
      await new Promise<void>((resolve) => {
        options.signal?.addEventListener('abort', () => resolve(), { once: true })
      })
      throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
    })
    vi.mocked(rm).mockImplementationOnce(async (path, options) => {
      if (typeof path === 'string' && path.startsWith(stagingPrefix)) {
        throw Object.assign(new Error('locked staging dir'), { code: 'EACCES' })
      }
      return realRm(path, options)
    })

    const failedCancel = controller
      .cloneForDevice('phone', 'op-locked', 'https://example.invalid/repo.git', parent, 'incoming')
      .catch((error: unknown) => error)
    await startedSecond.promise
    await expect(controller.cancelForDeviceWithOutcome('phone', 'op-locked')).resolves.toBe(
      'unconfirmed'
    )
    expect(await failedCancel).toMatchObject({ code: 'EACCES' })
    // Retrying cancel for an operation that ended unconfirmed must stay unconfirmed, not 'finished'.
    await expect(controller.cancelForDeviceWithOutcome('phone', 'op-locked')).resolves.toBe(
      'unconfirmed'
    )
    // Reusing an unconfirmed operationId must be rejected instead of clearing the unconfirmed record.
    await expect(
      controller.cloneForDevice(
        'phone',
        'op-locked',
        'https://example.invalid/repo.git',
        parent,
        'incoming'
      )
    ).rejects.toThrow(/already running/)
    await expect(controller.cancelForDeviceWithOutcome('phone', 'op-locked')).resolves.toBe(
      'unconfirmed'
    )

    vi.mocked(gitExecFileAsync).mockImplementation(realGitExecFileAsync)
    const source = join(parent, 'source.git')
    await realGitExecFileAsync(['init', '--bare', source], { cwd: parent, hostGit: true })
    const retried = await controller.cloneForDevice('phone', 'op-retry', source, parent, 'incoming')
    expect(retried.path).toBe(target)
    expect(repos.map((r) => r.id)).toEqual([retried.id])
    // Once a clone has finished, cancel reports 'finished' so a phone in `lost` can exit cleanly.
    await expect(controller.cancelForDeviceWithOutcome('phone', 'op-retry')).resolves.toBe(
      'finished'
    )
  } finally {
    vi.mocked(gitExecFileAsync).mockImplementation(realGitExecFileAsync)
    vi.mocked(rm).mockImplementation(realRm)
    await realRm(parent, { recursive: true, force: true })
  }
})

it('accepts exit-0 commands exceeding maxBuffer when allowTruncatedOutput is enabled and keeps tail stderr on failure', async () => {
  const ok = await execFileCaptureToTermination(
    process.execPath,
    ['-e', 'process.stderr.write("a".repeat(2048) + "TAIL_OK")'],
    { maxBuffer: 256, allowTruncatedOutput: true }
  )
  expect(ok.stderr).toContain('TAIL_OK')

  await expect(
    execFileCaptureToTermination(
      process.execPath,
      [
        '-e',
        'process.stderr.write("a".repeat(2048) + "\\nfatal: tail failure\\n"); process.exit(128)'
      ],
      { maxBuffer: 256, allowTruncatedOutput: true }
    )
  ).rejects.toThrow(/fatal: tail failure/)
})

it('prunes only same-host dead-PID staging dirs with sibling .inflight sentinels', async () => {
  const hostTag = await getStagingHostTag()
  expect(hostTag).toMatch(/^[0-9a-f]{8}$/)
  const parent = await mkdtemp(join(tmpdir(), 'orca-prune-staging-'))
  const foreignTag = hostTag === '00000000' ? 'ffffffff' : '00000000'
  // PID 2147483647 is not a live process on macOS/Linux/Windows.
  const deadPid = 2147483647
  try {
    const foreign = join(parent, `.orca-clone-${foreignTag}-${deadPid}-deadbeef`)
    await mkdir(foreign)
    await writeFile(`${foreign}.inflight`, '')
    await writeFile(join(foreign, 'in-flight.txt'), 'foreign')

    // Preserved completed checkout has no sibling `.inflight` sentinel and must never be reaped.
    const preserved = join(parent, `.orca-clone-${hostTag}-${deadPid}-cafebabe`)
    await mkdir(preserved)
    await writeFile(join(preserved, 'done.txt'), 'keep')

    const stale = join(parent, `.orca-clone-${hostTag}-${deadPid}-12345678`)
    await mkdir(stale)
    await writeFile(`${stale}.inflight`, '')
    await writeFile(join(stale, 'partial.txt'), 'reap me')

    await pruneStaleStagedCloneTargets(parent)

    await expect(readFile(join(foreign, 'in-flight.txt'), 'utf8')).resolves.toBe('foreign')
    await expect(readFile(join(preserved, 'done.txt'), 'utf8')).resolves.toBe('keep')
    await expect(stat(stale)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(`${stale}.inflight`)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    await realRm(parent, { recursive: true, force: true })
  }
})

it('defers staging cleanup on non-cancel failure until tree termination is proven', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'orca-noncancel-tree-'))
  const { controller } = createCloneController(parent)
  const treeVerified = Promise.withResolvers<void>()
  const cleanupDone = Promise.withResolvers<void>()
  vi.mocked(gitExecFileAsync).mockImplementationOnce(async (_args, options) => {
    options.observeTreeTermination?.(treeVerified.promise)
    throw new Error('git timed out.')
  })
  vi.mocked(rm).mockImplementation(async (path, options) => {
    const result = await realRm(path, options)
    if (typeof path === 'string' && path.startsWith(join(parent, '.orca-clone-'))) {
      cleanupDone.resolve()
    }
    return result
  })
  try {
    await expect(
      controller.clone('https://example.invalid/repo.git', parent, undefined, 'incoming')
    ).rejects.toThrow(/Clone failed:/)
    expect(
      (await readdir(parent)).filter(
        (entry) => entry.startsWith('.orca-clone-') && !entry.endsWith('.inflight')
      )
    ).toHaveLength(1)

    treeVerified.resolve()
    await cleanupDone.promise
    await vi.waitFor(async () => {
      expect((await readdir(parent)).filter((entry) => entry.startsWith('.orca-clone-'))).toEqual(
        []
      )
    })
  } finally {
    treeVerified.resolve()
    vi.mocked(gitExecFileAsync).mockImplementation(realGitExecFileAsync)
    vi.mocked(rm).mockImplementation(realRm)
    await realRm(parent, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32')(
  're-acquires the path lock when an ancestor symlink flips targets while queued',
  async () => {
    const parent = await mkdtemp(join(tmpdir(), 'orca-retarget-lock-'))
    const dirA = join(parent, 'a')
    const dirB = join(parent, 'b')
    const alias = join(parent, 'alias')
    await mkdir(dirA)
    await mkdir(dirB)
    await symlink(dirA, alias)
    const releaseA = Promise.withResolvers<void>()
    const releaseB = Promise.withResolvers<void>()
    const enteredA = Promise.withResolvers<void>()
    const enteredB = Promise.withResolvers<void>()
    const resolvedAliasToA = Promise.withResolvers<void>()
    const reacquiredOnB = Promise.withResolvers<void>()
    let aliasResolvedToBCount = 0
    let bActive = false
    let enteredWhileBActive = false
    let observedResolvedPath = ''
    try {
      const realDirA = await realRealpath(dirA)
      const realDirB = await realRealpath(dirB)
      const keyA = await getCanonicalClonePathLockKey(join(dirA, 'incoming'))
      const keyB = await getCanonicalClonePathLockKey(join(dirB, 'incoming'))
      const holdA = runWithClonePathLock(keyA, async () => {
        enteredA.resolve()
        await releaseA.promise
      })
      const holdB = runWithClonePathLock(keyB, async () => {
        bActive = true
        enteredB.resolve()
        await releaseB.promise
        bActive = false
      })
      await Promise.all([enteredA.promise, enteredB.promise])

      const aliasIncoming = join(alias, 'incoming')
      const resolvedAIncoming = join(realDirA, 'incoming')
      const resolvedBIncoming = join(realDirB, 'incoming')
      vi.mocked(resolveCreatePathAlias).mockImplementation(async (targetPath) => {
        const result = await realResolveCreatePathAlias(targetPath)
        if (targetPath === aliasIncoming && result === resolvedAIncoming) {
          resolvedAliasToA.resolve()
        }
        if (targetPath === aliasIncoming && result === resolvedBIncoming) {
          aliasResolvedToBCount += 1
          if (aliasResolvedToBCount >= 2) {
            reacquiredOnB.resolve()
          }
        }
        return result
      })

      const queued = runWithResolvedClonePathLock(aliasIncoming, async (resolved) => {
        enteredWhileBActive = bActive
        observedResolvedPath = resolved.resolvedClonePath
      })
      // Wait until `queued` has resolved alias -> dirA and parked behind holdA on keyA.
      await resolvedAliasToA.promise
      for (let i = 0; i < 5; i += 1) {
        await Promise.resolve()
      }

      // Flip alias from /a to /b while queued behind /a.
      await unlink(alias)
      await symlink(dirB, alias)
      releaseA.resolve()
      await holdA
      await Promise.race([reacquiredOnB.promise, queued])
      expect(observedResolvedPath).toBe('')
      expect(aliasResolvedToBCount).toBe(2)

      releaseB.resolve()
      await Promise.all([holdB, queued])
      expect(enteredWhileBActive).toBe(false)
      expect(observedResolvedPath).toBe(resolvedBIncoming)
    } finally {
      vi.mocked(resolveCreatePathAlias).mockImplementation(realResolveCreatePathAlias)
      releaseA.resolve()
      releaseB.resolve()
      await realRm(parent, { recursive: true, force: true })
    }
  }
)
