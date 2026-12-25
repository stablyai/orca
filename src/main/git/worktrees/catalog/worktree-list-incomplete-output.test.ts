import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as GitExecFile from '../../command-runner/git-exec-file'
import { git } from './core-worktree-repo.test-fixture'
import { readWorktreeList } from './worktree-list-reader'
import { areWorktreePathsEqual } from './worktree-path-comparison'

const listing = vi.hoisted(() => ({ launches: 0, incomplete: 0, onIncomplete: () => {} }))

vi.mock('../../command-runner/git-exec-file', async (importOriginal) => {
  const actual = await importOriginal<typeof GitExecFile>()
  return {
    ...actual,
    gitExecFileAsync: async (...call: Parameters<typeof actual.gitExecFileAsync>) => {
      if (call[0][0] === 'worktree') {
        listing.launches += 1
        if (listing.launches <= listing.incomplete) {
          listing.onIncomplete()
          throw Object.assign(new Error('Git stdout did not finish after exit.'), {
            code: 'ERR_ORCA_CHILD_STDOUT_DRAIN_INCOMPLETE'
          })
        }
      }
      return actual.gitExecFileAsync(...call)
    }
  }
})

let repo = ''

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'orca-incomplete-listing-')))
  git(repo, ['init', '--quiet'])
  listing.launches = 0
  listing.onIncomplete = () => {}
})

afterEach(() => {
  rmSync(repo, { recursive: true, force: true })
})

// Windows checkout removal lists worktrees again after deleting the files (#79494).
it('relists once when a held pipe hides the end of the first listing', async () => {
  listing.incomplete = 1
  const worktrees = await readWorktreeList(repo)
  expect(worktrees).toHaveLength(1)
  expect(areWorktreePathsEqual(worktrees[0]?.path ?? '', repo)).toBe(true)
  expect(listing.launches).toBe(2)
})

it('never accepts a listing whose end stays hidden', async () => {
  listing.incomplete = 2
  await expect(readWorktreeList(repo)).rejects.toMatchObject({
    code: 'ERR_ORCA_CHILD_STDOUT_DRAIN_INCOMPLETE'
  })
  expect(listing.launches).toBe(2)
})

it('does not relist after the caller aborts', async () => {
  listing.incomplete = 1
  const controller = new AbortController()
  listing.onIncomplete = () => controller.abort()
  await expect(readWorktreeList(repo, { signal: controller.signal })).rejects.toThrow()
  expect(listing.launches).toBe(1)
})
