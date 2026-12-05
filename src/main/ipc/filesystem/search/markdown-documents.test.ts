import { ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnBundledRipgrep } from '../../../ripgrep/bundled-ripgrep-spawn'
import type * as BundledRipgrepSpawn from '../../../ripgrep/bundled-ripgrep-spawn'
import { createRealGitHistoryFixture } from '../../../../shared/git/history/git-history-real-git.test-fixture'
import { listMarkdownDocuments } from './markdown-documents'

vi.mock('../../../ripgrep/bundled-ripgrep-spawn', async (importOriginal) => {
  const actual = await importOriginal<typeof BundledRipgrepSpawn>()
  return { spawnBundledRipgrep: vi.fn(actual.spawnBundledRipgrep) }
})

class FailedRipgrep extends ChildProcess {
  override stdout = new PassThrough()
  override stderr = new PassThrough()
}

/** rg that wrote nothing to stdout and exited 2 with this stderr. */
function ripgrepExitingWith(stderr: string): FailedRipgrep {
  const child = new FailedRipgrep()
  child.stdout.end()
  child.stderr.end(stderr)
  void Promise.all([
    new Promise((resolve) => child.stdout.once('end', resolve)),
    new Promise((resolve) => child.stderr.once('end', resolve))
  ]).then(() => child.emit('close', 2, null))
  child.stdout.resume()
  return child
}

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-markdown-listing-'))
  // Keep the machine's global gitignore out of the listing.
  for (const name of ['HOME', 'USERPROFILE', 'APPDATA', 'XDG_CONFIG_HOME']) {
    vi.stubEnv(name, join(root, '.home'))
  }
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, '.home', 'gitconfig'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
  vi.mocked(spawnBundledRipgrep).mockClear()
})

function put(relativePath: string, content = 'document', base = root): void {
  const filePath = join(base, relativePath)
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, content)
}

async function listedPaths(workspaceRoot = root): Promise<string[]> {
  return (await listMarkdownDocuments(workspaceRoot)).map((document) => document.relativePath)
}

describe('listMarkdownDocuments', () => {
  it('lists nothing for a root deleted before rg could start', async () => {
    rmSync(root, { recursive: true })

    await expect(listMarkdownDocuments(root)).resolves.toEqual([])
    expect(spawnBundledRipgrep).toHaveBeenCalledOnce()
  })

  it('lists nothing for a root deleted before rg read its cwd', async () => {
    vi.mocked(spawnBundledRipgrep).mockImplementationOnce(() => {
      rmSync(root, { recursive: true })
      return ripgrepExitingWith(
        'rg: failed to get current working directory: No such file or directory (os error 2)'
      )
    })

    await expect(listMarkdownDocuments(root)).resolves.toEqual([])
  })

  it('still reports a listing failure for a root that exists', async () => {
    vi.mocked(spawnBundledRipgrep).mockImplementationOnce(() =>
      ripgrepExitingWith('rg: docs: Permission denied (os error 13)')
    )

    await expect(listMarkdownDocuments(root)).rejects.toThrow(
      'Markdown document listing failed (2): rg: docs: Permission denied (os error 13)'
    )
  })
})

it('honors the workspace ignore files without a git repository', async () => {
  put('.gitignore', 'archived-clone/\nold-notes/\n')
  put('.ignore', 'docs-cache/\n')
  put('README.md')
  put('docs/guide.md')
  put('.github/PULL_REQUEST_TEMPLATE.md')
  put('archived-clone/README.md')
  put('old-notes/README.md')
  put('docs-cache/api.md')
  put('node_modules/pkg/README.md')
  expect(await listedPaths()).toEqual([
    '.github/PULL_REQUEST_TEMPLATE.md',
    'docs/guide.md',
    'README.md'
  ])
})

it('does not apply ignore files from directories above the workspace', async () => {
  put('.gitignore', 'workspace/\nnotes/\n')
  put('workspace/.gitignore', 'archived-clone/\n')
  put('workspace/README.md')
  put('workspace/notes/todo.md')
  put('workspace/archived-clone/README.md')
  expect(await listedPaths(join(root, 'workspace'))).toEqual(['notes/todo.md', 'README.md'])
})

// Real Git writes the `.git` file a linked worktree is opened through.
it('honors the common repository info/exclude in a linked git worktree', async () => {
  const {
    root: gitRoot,
    git,
    cleanup
  } = await createRealGitHistoryFixture('orca-markdown-listing-')
  try {
    const repoPath = join(gitRoot, 'repo')
    const worktreePath = join(gitRoot, 'linked')
    put('repo/README.md', 'document', gitRoot)
    await git(['init', '--quiet'], repoPath)
    await git(['add', 'README.md'], repoPath)
    await git(
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '--quiet',
        '-m',
        'seed'
      ],
      repoPath
    )
    await git(['worktree', 'add', '--quiet', '-b', 'feature', worktreePath], repoPath)

    put('repo/.git/info/exclude', 'generated/\n', gitRoot)
    put('linked/docs/guide.md', 'document', gitRoot)
    put('linked/generated/api.md', 'document', gitRoot)

    expect(await listedPaths(worktreePath)).toEqual(['docs/guide.md', 'README.md'])
  } finally {
    await cleanup()
  }
})
