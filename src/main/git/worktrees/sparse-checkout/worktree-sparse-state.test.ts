import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isWorktreeSparseCheckoutDisabled } from './worktree-sparse-state'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-sparse-state-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function writeMainRepo(sharedConfig: string | null): Promise<string> {
  const repo = join(root, 'repo')
  await mkdir(join(repo, '.git'), { recursive: true })
  if (sharedConfig !== null) {
    await writeFile(join(repo, '.git', 'config'), sharedConfig)
  }
  return repo
}

async function writeLinkedWorktree(
  repo: string,
  name: string,
  worktreeConfig?: string
): Promise<string> {
  const gitDir = join(repo, '.git', 'worktrees', name)
  await mkdir(gitDir, { recursive: true })
  await writeFile(join(gitDir, 'commondir'), '../..\n')
  if (worktreeConfig !== undefined) {
    await writeFile(join(gitDir, 'config.worktree'), worktreeConfig)
  }
  const worktree = join(root, name)
  await mkdir(worktree, { recursive: true })
  await writeFile(join(worktree, '.git'), `gitdir: ${gitDir}\n`)
  return worktree
}

describe('isWorktreeSparseCheckoutDisabled', () => {
  it('allows a full source when only a sibling is sparse (extensions.worktreeConfig on)', async () => {
    const repo = await writeMainRepo('[extensions]\n\tworktreeConfig = true\n')
    const sparseSibling = await writeLinkedWorktree(
      repo,
      'sparse-sibling',
      '[core]\n\tsparseCheckout = true\n'
    )
    expect(await isWorktreeSparseCheckoutDisabled(repo)).toBe(true)
    expect(await isWorktreeSparseCheckoutDisabled(sparseSibling)).toBe(false)
  })

  it('honours a per-worktree sparseCheckout=false override of a sparse shared config', async () => {
    const repo = await writeMainRepo(
      '[core]\n\tsparseCheckout = true\n[extensions]\n\tworktreeConfig = true\n'
    )
    await writeFile(join(repo, '.git', 'config.worktree'), '[core]\n\tsparseCheckout = false\n')
    const inheriting = await writeLinkedWorktree(repo, 'inheriting')
    expect(await isWorktreeSparseCheckoutDisabled(repo)).toBe(true)
    expect(await isWorktreeSparseCheckoutDisabled(inheriting)).toBe(false)
  })

  it('ignores stale config.worktree when extensions.worktreeConfig is off', async () => {
    const repo = await writeMainRepo('[core]\n\tbare = false\n')
    const stale = await writeLinkedWorktree(repo, 'stale', '[core]\n\tsparseCheckout = true\n')
    expect(await isWorktreeSparseCheckoutDisabled(stale)).toBe(true)
  })

  it('fails closed when the shared config is missing', async () => {
    const repo = await writeMainRepo(null)
    expect(await isWorktreeSparseCheckoutDisabled(repo)).toBe(false)
  })
})
