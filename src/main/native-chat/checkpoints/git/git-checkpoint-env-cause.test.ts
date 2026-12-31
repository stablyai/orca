import { afterEach, describe, expect, it, vi } from 'vitest'
import { getGitOperationCause, runWithGitCause } from '../../../observability/git-operation-cause'
import { setActiveSink } from '../../../observability/tracer'

const { gitExecFileAsyncMock } = vi.hoisted(() => ({
  gitExecFileAsyncMock: vi.fn()
}))

vi.mock('../../../git/command-runner/git-exec-file', () => ({
  gitExecFileAsync: gitExecFileAsyncMock
}))

import { runCheckpointGit } from './git-checkpoint-env'

afterEach(() => {
  gitExecFileAsyncMock.mockReset()
  setActiveSink(null)
})

describe('runCheckpointGit termination observation and cause attribution', () => {
  it('forwards observeChildTermination via onChildTermination without blocking rejection', async () => {
    let releaseChild!: () => void
    const childEnded = new Promise<void>((resolve) => {
      releaseChild = resolve
    })
    gitExecFileAsyncMock.mockImplementationOnce(
      async (
        _args: string[],
        options?: { observeChildTermination?: (ended: Promise<void>) => void }
      ) => {
        options?.observeChildTermination?.(childEnded)
        throw new Error('timed out')
      }
    )

    const observed: Promise<void>[] = []
    await expect(
      runCheckpointGit(
        {
          cwd: process.cwd(),
          onChildTermination: (ended) => observed.push(ended)
        },
        ['add', '-A']
      )
    ).rejects.toThrow('timed out')

    expect(observed).toEqual([childEnded])
    releaseChild()
    await childEnded
  })

  it('still awaits observeChildTermination when terminationBarrier is true', async () => {
    let releaseChild!: () => void
    let childSettled = false
    const childEnded = new Promise<void>((resolve) => {
      releaseChild = () => {
        childSettled = true
        resolve()
      }
    })
    gitExecFileAsyncMock.mockImplementationOnce(
      async (
        _args: string[],
        options?: { observeChildTermination?: (ended: Promise<void>) => void }
      ) => {
        options?.observeChildTermination?.(childEnded)
        throw new Error('timed out')
      }
    )

    const run = runCheckpointGit({ cwd: process.cwd(), terminationBarrier: true }, ['add', '-A'])
    let settled = false
    const settledPromise = run.catch(() => {
      settled = true
    })

    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(childSettled).toBe(false)

    releaseChild()
    await settledPromise
    expect(settled).toBe(true)
    expect(childSettled).toBe(true)
  })

  it('propagates checkpoint GitOperationCause inside runWithGitCause', async () => {
    setActiveSink({ push: () => {}, flush: () => {}, close: () => {} })
    let seenCause: ReturnType<typeof getGitOperationCause>
    gitExecFileAsyncMock.mockImplementationOnce(async () => {
      const current = getGitOperationCause()
      seenCause = current ? { ...current } : undefined
      return { stdout: '', stderr: '' }
    })

    await runWithGitCause(
      { family: 'checkpoint', reason: 'checkpoint-capture', cache: 'uncached' },
      undefined,
      () => runCheckpointGit({ cwd: process.cwd() }, ['status'])
    )

    expect(seenCause).toMatchObject({
      family: 'checkpoint',
      reason: 'checkpoint-capture',
      cache: 'uncached',
      active: true
    })
  })
})
