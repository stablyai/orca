// The branch picker's local-branch read: once the identity resolved, its HEAD read touches the WSL
// share. A distro whose link died since (`wsl -t` mid-read) must not be read again: it would boot.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type Fake = {
  headReads: number
  gitReads: number
  gitExecs: number
  refsError: Error | null
  worktreeQueued: Promise<void>
  stopAfterIdentity: () => void
  beforeGitExec: () => void
}

const fake = vi.hoisted((): Fake => ({
  headReads: 0,
  gitReads: 0,
  gitExecs: 0,
  refsError: null,
  worktreeQueued: Promise.resolve(),
  stopAfterIdentity: (): void => {},
  beforeGitExec: (): void => {}
}))

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readFile: async () => {
    fake.headReads += 1
    return 'ref: refs/heads/main\n'
  }
}))
vi.mock('./branch-ref-snapshot-identity', () => ({
  resolveBranchSnapshotIdentity: async (cwd: string) => {
    fake.stopAfterIdentity()
    return {
      key: 'k',
      commonDir: `${cwd}\\.git`,
      gitDir: `${cwd}\\.git`,
      checkoutKey: 'c',
      cwd,
      git: {}
    }
  }
}))
vi.mock('./branch-ref-snapshot-store', () => ({
  BranchSnapshotIdentityChanged: class extends Error {},
  BranchRefSnapshotStore: class {
    async localRefs() {
      fake.gitReads += 1
      if (fake.refsError) {
        throw fake.refsError
      }
      return []
    }
  }
}))
// The worktree read runs Git: like the real runner, it checks the read's tripwire right before.
vi.mock('../../worktrees/catalog/worktree-list-reader', async () => {
  const { throwIfWslStopTripped } = await import('../../../wsl/filesystem/wsl-stop-tripwire-scope')
  return {
    readTranslatedWorktreeGraph: async () => {
      fake.gitReads += 1
      await fake.worktreeQueued
      fake.beforeGitExec()
      throwIfWslStopTripped()
      fake.gitExecs += 1
      return []
    }
  }
})
vi.mock('../../repository-git-cause', () => ({
  withRepositoryGitCause: (_path: string, _git: unknown, _cause: unknown, run: () => unknown) =>
    run()
}))

import { noteWslDistroMayHaveStopped } from '../../../wsl/discovery/wsl-background-distro-gate'
import { snapshotLocalBranchMetadata } from './branch-ref-snapshot'
import { setLocalGitRuntimeRouter } from '../../command-runner/host-routing/local-git-runtime-route'

const platform = process.platform
let distroId = 0

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  fake.headReads = 0
  fake.gitReads = 0
  fake.gitExecs = 0
  fake.refsError = null
  fake.worktreeQueued = Promise.resolve()
  fake.stopAfterIdentity = () => {}
  fake.beforeGitExec = () => {}
})

afterEach(() => {
  setLocalGitRuntimeRouter(null)
  Object.defineProperty(process, 'platform', { value: platform })
})

it('reads neither HEAD nor Git once the distro may have stopped after the identity resolved', async () => {
  const distro = `Branches${++distroId}`
  fake.stopAfterIdentity = () => noteWslDistroMayHaveStopped(distro)

  await expect(
    snapshotLocalBranchMetadata(`\\\\wsl.localhost\\${distro}\\home\\me\\repo`)
  ).rejects.toMatchObject({ code: 'WSL_DISTRO_STOPPED' })
  expect(fake.headReads).toBe(0)
  expect(fake.gitReads).toBe(0)
})

it('reads HEAD and the branches while the distro keeps running', async () => {
  const distro = `Branches${++distroId}`
  const metadata = await snapshotLocalBranchMetadata(`\\\\wsl.localhost\\${distro}\\home\\me\\repo`)
  expect(metadata.refs).toEqual([])
  expect(fake.headReads).toBe(1)
})

it('starts no Git exec of the read once the distro may have stopped while it ran', async () => {
  const distro = `Branches${++distroId}`
  fake.beforeGitExec = () => noteWslDistroMayHaveStopped(distro)

  await expect(
    snapshotLocalBranchMetadata(`\\\\wsl.localhost\\${distro}\\home\\me\\repo`)
  ).rejects.toMatchObject({ code: 'WSL_DISTRO_STOPPED' })
  expect(fake.gitExecs).toBe(0)
})

it('guards the Git execs of a C:\\ project whose Git runs in a distro, though the caller names none', async () => {
  // Ref search passes no options: only the project's runtime routes its Git into the distro.
  const distro = `Branches${++distroId}`
  setLocalGitRuntimeRouter(() => distro)
  fake.beforeGitExec = () => noteWslDistroMayHaveStopped(distro)

  await expect(snapshotLocalBranchMetadata('C:\\work\\repo')).rejects.toMatchObject({
    code: 'WSL_DISTRO_STOPPED'
  })
  expect(fake.gitExecs).toBe(0)
})

it('ends the read only after a sibling still queued when another failed, so it spawns nothing after a stop', async () => {
  // The ref read fails at once while the worktree read waits for admission; then `wsl -t` lands.
  const distro = `Branches${++distroId}`
  const queue = Promise.withResolvers<void>()
  fake.refsError = new Error('refs failed')
  fake.worktreeQueued = queue.promise

  const read = snapshotLocalBranchMetadata(`\\\\wsl.localhost\\${distro}\\home\\me\\repo`)
  const outcome = read.catch((error: unknown) => error)
  await new Promise<void>((resolve) => setImmediate(resolve))
  noteWslDistroMayHaveStopped(distro)
  queue.resolve()

  expect(await outcome).toMatchObject({ code: 'WSL_DISTRO_STOPPED' })
  expect(fake.gitExecs).toBe(0)
})

it('reports the stop, not a Git failure it caused, when both end the read', async () => {
  // Git exits 1 as WSL goes down; the worktree read then hears the stop. The user is told why.
  const distro = `Branches${++distroId}`
  fake.refsError = new Error('git exited with 1.')
  fake.beforeGitExec = () => noteWslDistroMayHaveStopped(distro)

  await expect(
    snapshotLocalBranchMetadata(`\\\\wsl.localhost\\${distro}\\home\\me\\repo`)
  ).rejects.toThrow(`WSL distro '${distro}' is not running.`)
})
