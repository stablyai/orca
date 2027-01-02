import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { GitCommandTimeoutError } from '#shared/git/commands/git-command-timeout'
import { composeWorktreeId } from '#shared/worktree/id'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import { recreateArchivedCheckout } from '../../../runtime/workspaces/archive/workspace-archive-checkout'
import type * as GitExecFile from '../../command-runner/git-exec-file'
import { git } from '../catalog/core-worktree-repo.test-fixture'
import type * as OperationOptions from '../worktree-operation-options'
import { addWorktree } from './worktree-add'
import { addSparseWorktree } from './worktree-sparse-add'

const timedOut = vi.hoisted(() => ({ command: '', hookOutlivesStop: false, after: 0 }))

vi.mock('../worktree-operation-options', async (original) => ({
  ...(await original<typeof OperationOptions>()),
  WORKTREE_REMOVAL_REGISTRATION_TIMEOUT_MS: 1_000
}))

// The files are written, then the hook overruns: as on Windows, the error carries no output.
vi.mock('../../command-runner/git-exec-file', async (original) => {
  const actual = await original<typeof GitExecFile>()
  const gitExecFileAsync: typeof actual.gitExecFileAsync = async (args, options) => {
    if (!timedOut.command || !args.includes(timedOut.command)) {
      timedOut.after += 1
      return actual.gitExecFileAsync(args, options)
    }
    await actual.gitExecFileAsync(args, options)
    if (timedOut.hookOutlivesStop) {
      options.observeChildTermination?.(new Promise(() => {}), true)
    }
    timedOut.after = 0
    throw new GitCommandTimeoutError(180_000)
  }
  return { ...actual, gitExecFileAsync }
})

describe('a checkout hook that overruns the time limit', () => {
  let root = ''
  let repoPath = ''
  let path = ''

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-hook-timeout-')))
    testState.dir = root
    repoPath = join(root, 'repo')
    path = join(root, 'topic')
    git(root, ['init', '-q', '-b', 'main', repoPath])
    mkdirSync(join(repoPath, 'src'))
    writeFileSync(join(repoPath, 'src', 'index.ts'), 'export {}\n')
    git(repoPath, ['add', '-A'])
    git(repoPath, ['commit', '-qm', 'initial'])
  })

  afterEach(async () => {
    Object.assign(timedOut, { command: '', hookOutlivesStop: false })
    await closeTestStores()
    await removeTree(root)
  })

  it.each([
    ['full', 'add'],
    ['sparse', 'checkout']
  ])('gives up on a hook that will not end and keeps the %s checkout', async (kind, command) => {
    Object.assign(timedOut, { command, hookOutlivesStop: true })
    const options = { pathProvenAbsent: true }

    await expect(
      kind === 'sparse'
        ? addSparseWorktree(repoPath, path, 'topic', ['src'], 'main', false, options)
        : addWorktree(repoPath, path, 'topic', 'main', false, false, options)
    ).rejects.toThrow(GitCommandTimeoutError)

    expect(timedOut.after).toBe(0)
    expect(existsSync(join(path, 'src', 'index.ts'))).toBe(true)
  })

  it.each([undefined, 'vacant' as const])(
    'restores an archived workspace with a warning (restore guard %s)',
    async (restoreGuard) => {
      git(repoPath, ['branch', 'topic'])
      const repo = makeRepo({ path: repoPath })
      const id = composeWorktreeId(repo.id, path)
      const store = createStore()
      store.addRepo(repo)
      store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'local' }), {
        isArchived: true,
        archivedCheckout: { branch: 'topic', archivedAt: 1, restoreGuard }
      })
      timedOut.command = 'add'

      const restored = await recreateArchivedCheckout(store, repo, id, path, 'topic')

      expect(restored.checkoutHookWarning).toMatch(/hook was still running/)
      expect(existsSync(join(path, 'src', 'index.ts'))).toBe(true)
    }
  )
})
