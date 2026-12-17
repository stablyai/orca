import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  checkWorktreeCheckoutReuseForBranch,
  matchesGitOnBranchPattern
} from './worktree-checkout-reuse-config'

let root: string
let repoPath: string

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await runProcess({ program: 'git', args, cwd })
  expect(result.code, result.stderr).toBe(0)
  return result.stdout.trim()
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-onbranch-matcher-')))
  repoPath = join(root, 'repo')
  await git(root, 'init', '--quiet', repoPath)
  await git(repoPath, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  await git(repoPath, 'config', 'user.email', 'test@example.com')
  await git(repoPath, 'config', 'user.name', 'Test User')
  await git(repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'init')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it('matches Git includeIf.onbranch wildmatch semantics across patterns and UTF-8 bytes, failing closed on brackets and escapes', async () => {
  const patterns = [
    'main',
    'feature/',
    'feature/**',
    'feature/*',
    'feature-*',
    '**/foo',
    'a/**/b',
    'a/***/b',
    'a**b',
    '**',
    '**/',
    '/**',
    '/',
    '*',
    '*/*',
    '**/a/**',
    'f?ature',
    'f??ature',
    'lang/???',
    'Feature/**'
  ]
  const branches = [
    'main',
    'main2',
    'feature',
    'feature/a',
    'feature/a/b',
    'Feature/a',
    'feature-work',
    'feature-a/b',
    'foo',
    'x/foo',
    'x/y/foo',
    'a/b',
    'a/x/b',
    'a/x/y/b',
    'axb',
    'a',
    'f/ature',
    'féature',
    'lang/日'
  ]

  let rulesConf = ''
  for (const [index, pattern] of patterns.entries()) {
    await writeFile(join(repoPath, '.git', `p${index}.conf`), `[probe]\n\tk${index} = 1\n`)
    rulesConf += `[includeIf "onbranch:${pattern}"]\n\tpath = p${index}.conf\n`
  }
  await writeFile(join(repoPath, '.git', 'rules.conf'), rulesConf)
  await git(repoPath, 'config', 'include.path', 'rules.conf')

  for (const branch of branches) {
    await git(repoPath, 'symbolic-ref', 'HEAD', `refs/heads/${branch}`)
    const probeResult = await runProcess({
      program: 'git',
      args: ['config', '--includes', '--name-only', '--get-regexp', '^probe\\.k'],
      cwd: repoPath
    })
    const gitMatched = new Set(
      probeResult.code === 0
        ? probeResult.stdout
            .split('\n')
            .filter(Boolean)
            .map((key) => Number(key.slice('probe.k'.length)))
        : []
    )
    for (const [index, pattern] of patterns.entries()) {
      expect(
        matchesGitOnBranchPattern(branch, pattern),
        `pattern=${JSON.stringify(pattern)} branch=${JSON.stringify(branch)}`
      ).toBe(gitMatched.has(index))
    }
  }

  // Fail closed on bracket classes and backslash escapes rather than approximating POSIX wildmatch.
  expect(matchesGitOnBranchPattern('fix/unrelated', '[a-z]/**')).toBe(true)
  expect(matchesGitOnBranchPattern('fix/unrelated', 'feature\\*')).toBe(true)
})

it('reports allow, mismatch, and unverified accurately across config states', async () => {
  expect(await checkWorktreeCheckoutReuseForBranch(repoPath, 'feature/a', {})).toBe('allow')

  await writeFile(
    join(repoPath, '.git', 'nested.conf'),
    '[includeIf "onbranch:feature/"]\n\tpath = missing-or-real.conf\n'
  )
  await git(repoPath, 'config', 'include.path', 'nested.conf')

  expect(await checkWorktreeCheckoutReuseForBranch(repoPath, 'feature/a', {})).toBe('mismatch')
  expect(await checkWorktreeCheckoutReuseForBranch(repoPath, 'fix/unrelated', {})).toBe('allow')

  await writeFile(join(repoPath, '.git', 'config'), '[broken\n')
  expect(await checkWorktreeCheckoutReuseForBranch(repoPath, 'fix/unrelated', {})).toBe(
    'unverified'
  )
})
