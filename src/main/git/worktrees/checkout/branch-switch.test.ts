import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitStatusResult } from '../../../../shared/git/status/git-status-types'

const gitExecFileAsync = vi.fn()

vi.mock('../../command-runner/git-exec-file', () => ({
  gitExecFileAsync: (args: string[], options?: object) => gitExecFileAsync(args, options)
}))

vi.mock('../../command-runner/git-worktree-mutation-state', () => ({
  isGitWorktreeMutationInFlight: vi.fn(async () => false)
}))

vi.mock('../../source-control/mutations/git-conflict-operation', () => ({
  readOperationInProgress: vi.fn(async () => null)
}))

import { BranchSwitchRefusedError, switchBranchGuarded } from './branch-switch'

const cleanStatus: GitStatusResult = {
  branch: 'refs/heads/main',
  head: '0123456789abcdef0123456789abcdef01234567',
  entries: [],
  conflictOperation: 'unknown'
}

const HASH = '0123456789abcdef0123456789abcdef01234567'

describe('switchBranchGuarded hidden submodule check', () => {
  beforeEach(() => {
    gitExecFileAsync.mockReset()
  })

  it.each([
    {
      label: 'preserves spaced and Unicode submodule path without C-quoting',
      statusOutput: `1 .M S.M. 160000 160000 160000 ${HASH} ${HASH} libs/caf\u00e9 sub\0`,
      expectedPath: 'libs/caf\u00e9 sub'
    },
    {
      label: 'preserves tab in renamed submodule path and ignores origPath',
      statusOutput: `2 RM S.M. 160000 160000 160000 ${HASH} ${HASH} R100 libs/new\tname\0libs/old name\0`,
      expectedPath: 'libs/new\tname'
    },
    {
      label: 'does not append trailing CR from CRLF output',
      statusOutput: `1 .M S.M. 160000 160000 160000 ${HASH} ${HASH} libs/sub\0`,
      expectedPath: 'libs/sub'
    }
  ])('$label', async ({ statusOutput, expectedPath }) => {
    let seenStatusArgs: string[] = []
    gitExecFileAsync.mockImplementation(async (args: string[]) => {
      if (args[0] === 'ls-files') {
        return { stdout: '160000\0', stderr: '' }
      }
      if (args[0] === 'status') {
        seenStatusArgs = args
        if (!args.includes('-z')) {
          return {
            stdout:
              `1 .M S.M. 160000 160000 160000 ${HASH} ${HASH} "libs/caf\\303\\251 sub"\r\n` +
              `2 RM S.M. 160000 160000 160000 ${HASH} ${HASH} R100 libs/new\tlibs/old\r\n`,
            stderr: ''
          }
        }
        return { stdout: statusOutput, stderr: '' }
      }
      return { stdout: '', stderr: '' }
    })

    const error = await switchBranchGuarded(
      '/repo',
      'feature',
      {},
      {
        getStatus: async () => cleanStatus,
        checkout: async () => ({ skippedPaths: [] }),
        getAgentBlocker: async () => null
      }
    ).catch((err: unknown) => err)

    expect(seenStatusArgs).toContain('-z')
    expect(error).toBeInstanceOf(BranchSwitchRefusedError)
    expect((error as Error).message).toBe(
      `Commit, stash or clean the changes inside submodule ${expectedPath} before switching branches.`
    )
  })

  it('negative control: skips origPath token of a clean rename record', async () => {
    gitExecFileAsync.mockImplementation(async (args: string[]) => {
      if (args[0] === 'ls-files') {
        return { stdout: '160000\0', stderr: '' }
      }
      if (args[0] === 'status') {
        if (!args.includes('-z')) {
          return { stdout: `1 .M S.M. 160000 160000 160000 ${HASH} ${HASH} fake\n`, stderr: '' }
        }
        return {
          stdout: `2 R. S... 160000 160000 160000 ${HASH} ${HASH} R100 libs/clean\u00001 .M S.M. 160000 160000 160000 ${HASH} ${HASH} fake\0`,
          stderr: ''
        }
      }
      return { stdout: '', stderr: '' }
    })

    const result = await switchBranchGuarded(
      '/repo',
      'feature',
      {},
      {
        getStatus: async () => cleanStatus,
        checkout: async () => ({ skippedPaths: [] }),
        getAgentBlocker: async () => null
      }
    )

    expect(result.branch).toBe('feature')
  })
})
