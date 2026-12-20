import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GitCommandTimeoutError } from '../../../../shared/git/commands/git-command-timeout'

const gitExecFileAsync = vi.hoisted(() => vi.fn())

vi.mock('../../../git/command-runner/git-exec-file', () => ({ gitExecFileAsync }))

import { getPRConflictSummary, setPRConflictSummaryRemoteFetches } from './conflict-summary'

const PARTIAL_LIST = `${'a'.repeat(40)}\0first.txt\0`

function failMergeTreeWith(error: Error & { code?: unknown; stdout?: string }): void {
  gitExecFileAsync.mockImplementation(async (args: string[]) => {
    if (args[0] === 'merge-base') {
      return { stdout: `${'b'.repeat(40)}\n`, stderr: '' }
    }
    if (args[0] === 'rev-list') {
      return { stdout: '1\n', stderr: '' }
    }
    if (args[0] === 'merge-tree') {
      throw error
    }
    throw Object.assign(new Error('not found'), { code: 128, stdout: '' })
  })
}

describe('PR conflict summary with partial merge-tree output', () => {
  beforeEach(() => {
    gitExecFileAsync.mockReset()
    setPRConflictSummaryRemoteFetches({
      refreshRemoteTrackingBaseForPreview: async () => ({ ok: true })
    })
  })

  it.each([
    ['a timeout', Object.assign(new GitCommandTimeoutError(120_000), { stdout: PARTIAL_LIST })],
    [
      'an output overflow',
      Object.assign(new Error('maxBuffer exceeded'), {
        code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
        stdout: PARTIAL_LIST
      })
    ],
    ['a fatal exit', Object.assign(new Error('fatal'), { code: 128, stdout: PARTIAL_LIST })],
    [
      'a signal with exit code 1',
      Object.assign(new Error('terminated'), {
        code: 1,
        signal: 'SIGTERM',
        killed: true,
        stdout: PARTIAL_LIST
      })
    ]
  ])('reports no summary after %s', async (_label, error) => {
    failMergeTreeWith(error)

    const summary = await getPRConflictSummary(
      `/repo-${_label}`,
      'main',
      'c'.repeat(40),
      'd'.repeat(40)
    )

    expect(summary).toBeUndefined()
  })

  it('shares a slow preview but lets a manual refresh finish with the full budget', async () => {
    const deadlines: (number | undefined)[] = []
    gitExecFileAsync.mockImplementation(async (args: string[], options: { timeout?: number }) => {
      if (args[0] === 'merge-base') {
        return { stdout: 'b'.repeat(40) }
      }
      if (args[0] === 'rev-list') {
        return { stdout: '1' }
      }
      if (args[0] === 'merge-tree') {
        deadlines.push(options.timeout)
        if (options.timeout && options.timeout < 20_000) {
          throw new GitCommandTimeoutError(options.timeout)
        }
        throw Object.assign(new Error('conflict'), { code: 1, stdout: PARTIAL_LIST })
      }
      throw new Error('not found')
    })
    const read = (admissionTier: 'background' | 'interactive') =>
      getPRConflictSummary('/slow-preview', 'main', 'c'.repeat(40), 'd'.repeat(40), {
        admissionTier
      })
    const [preview, manual] = await Promise.all([read('background'), read('interactive')])
    expect(preview).toBeUndefined()
    expect(manual?.files).toEqual(['first.txt'])
    expect(await read('background')).toEqual(manual)
    expect(deadlines).toEqual([15_000, undefined])
  })

  it('lists the files of a merge-tree that exited 1 on a conflict', async () => {
    failMergeTreeWith(Object.assign(new Error('conflict'), { code: 1, stdout: PARTIAL_LIST }))

    const summary = await getPRConflictSummary(
      '/repo-conflict',
      'main',
      'c'.repeat(40),
      'd'.repeat(40)
    )

    expect(summary?.files).toEqual(['first.txt'])
  })
})
