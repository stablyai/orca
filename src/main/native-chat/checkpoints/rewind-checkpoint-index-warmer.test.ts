import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as GitExecFileModule from '../../git/command-runner/git-exec-file'
import type * as GitStreamModule from '../../git/command-runner/git-stream-stdout'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import type * as CaptureModule from './git-checkpoint-capture'
import { warmGitCheckpointIndex } from './git-checkpoint-capture'
import { CheckpointTimeoutTracker } from './rewind-checkpoint-budget'
import { RewindCheckpointIndexWarmer } from './rewind-checkpoint-index-warmup'

installRealWorkerThreadChildProcesses()

const tiers = vi.hoisted((): (string | undefined)[] => [])

vi.mock('../../git/command-runner/git-exec-file', async (importOriginal) => {
  const actual = await importOriginal<typeof GitExecFileModule>()
  return {
    ...actual,
    gitExecFileAsync: (...args: Parameters<typeof actual.gitExecFileAsync>) => {
      tiers.push(args[1].admissionTier)
      return actual.gitExecFileAsync(...args)
    }
  }
})

vi.mock('../../git/command-runner/git-stream-stdout', async (importOriginal) => {
  const actual = await importOriginal<typeof GitStreamModule>()
  return {
    ...actual,
    gitStreamStdout: (...args: Parameters<typeof actual.gitStreamStdout>) => {
      tiers.push(args[1].admissionTier)
      return actual.gitStreamStdout(...args)
    }
  }
})

vi.mock('./git-checkpoint-capture', async (importOriginal) => {
  const actual = await importOriginal<typeof CaptureModule>()
  return { ...actual, warmGitCheckpointIndex: vi.fn(actual.warmGitCheckpointIndex) }
})

const warm = vi.mocked(warmGitCheckpointIndex)
const logger = { info: () => {}, warn: () => {}, error: () => {} }
const createWarmer = () => new RewindCheckpointIndexWarmer(new CheckpointTimeoutTracker(), logger)
const input = (sessionId: string, workspace = 'repo') => ({
  sessionId,
  cwd: path.join(tmpdir(), workspace),
  wslDistro: null,
  checkpointRef: `refs/orca/checkpoints/${sessionId}/turn`,
  lockKey: workspace
})
const settle = () => new Promise((resolve) => setImmediate(resolve))
const cleanups: string[] = []

beforeEach(() => {
  tiers.length = 0
  warm.mockReset()
})

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function holdWarmUps(count: number): (() => void)[] {
  return Array.from({ length: count }, () => {
    const held = Promise.withResolvers<void>()
    warm.mockImplementationOnce(() => held.promise)
    return () => held.resolve()
  })
}

async function createRepo(): Promise<string> {
  const repo = await mkdtemp(path.join(tmpdir(), 'orca-index-warmer-'))
  cleanups.push(repo)
  const git = (args: string[]) => promisify(execFile)('git', args, { cwd: repo })
  await git(['init', '-b', 'main'])
  await git(['config', 'user.name', 'Test'])
  await git(['config', 'user.email', 'test@example.com'])
  await writeFile(path.join(repo, 'tracked.txt'), 'v1\n')
  await git(['add', '.'])
  await git(['commit', '-m', 'initial'])
  await writeFile(path.join(repo, 'tracked.txt'), 'v2\n')
  return repo
}

it('remembers a capture that succeeds while the warm-up runs', async () => {
  const warmer = createWarmer()
  const [finish] = holdWarmUps(2)
  warmer.start(input('chat'))
  warmer.noteCaptured('chat', 'repo')
  warmer.start(input('chat'))
  expect(warm).toHaveBeenCalledTimes(1)
  finish!()
  await settle()
  warmer.start(input('chat'))
  expect(warm).toHaveBeenCalledTimes(2)
})

it('gives each chat of a workspace its own try, one at a time', async () => {
  const warmer = createWarmer()
  const [finish] = holdWarmUps(2)
  warmer.start(input('first'))
  warmer.start(input('second'))
  expect(warm).toHaveBeenCalledTimes(1)
  finish!()
  await settle()
  warmer.start(input('first'))
  expect(warm).toHaveBeenCalledTimes(1)
  warmer.start(input('second'))
  expect(warm).toHaveBeenCalledTimes(2)
})

it('does not start a workspace twice when many others were tried meanwhile', () => {
  const warmer = createWarmer()
  holdWarmUps(131)
  for (let i = 0; i < 130; i++) {
    warmer.start(input('chat', `repo-${i}`))
  }
  warmer.start(input('chat', 'repo-0'))
  expect(warm).toHaveBeenCalledTimes(130)
})

it('deletes a chat after its warm-up ended and starts none meanwhile', async () => {
  const warmer = createWarmer()
  const [finish] = holdWarmUps(2)
  warmer.start(input('chat'))
  const events: string[] = []
  const deleting = warmer.whileStopped('chat', async () => {
    events.push('delete')
    warmer.start(input('chat', 'other'))
  })
  await settle()
  expect(warm.mock.calls[0]![0].signal?.aborted).toBe(true)
  expect(events).toEqual([])
  finish!()
  await deleting
  expect(events).toEqual(['delete'])
  expect(warm).toHaveBeenCalledTimes(1)
})

it('runs every Git command of a warm-up in the background tier', async () => {
  const repo = await createRepo()
  await warmGitCheckpointIndex(
    { cwd: repo, wslDistro: null, admissionTier: 'background' },
    'refs/orca/checkpoints/chat/turn'
  )
  expect(tiers.length).toBeGreaterThan(0)
  expect(new Set(tiers)).toEqual(new Set(['background']))
})

it('fails when the staged index could not be saved', async () => {
  const repo = await createRepo()
  await writeFile(path.join(repo, '.git', 'orca-checkpoint-indexes'), 'not a directory')
  await expect(
    warmGitCheckpointIndex({ cwd: repo, wslDistro: null }, 'refs/orca/checkpoints/chat/turn')
  ).rejects.toThrow('checkpoint index could not be saved')
})
