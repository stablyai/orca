import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import { addSparseWorktree } from './worktree-sparse-add'

const tempDirs: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  await removeTempDirs(tempDirs.splice(0))
})

it('checks out a sparse directory whose name has brackets, like a Next.js dynamic route', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-sparse-brackets-')))
  tempDirs.push(root)
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-global-gitconfig'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  const repo = join(root, 'repo')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  for (const dir of ['app/[locale]', 'app/l']) {
    mkdirSync(join(repo, dir), { recursive: true })
    writeFileSync(join(repo, dir, 'page.tsx'), 'export {}\n')
  }
  git('add', '.')
  git('-c', 'user.name=Orca', '-c', 'user.email=orca@example.com', 'commit', '-q', '-m', 'init')

  const worktree = join(root, 'wt')
  // Why: Git rejects [ ] in cone-mode directories as patterns unless the check is skipped.
  await addSparseWorktree(repo, worktree, 'feature', ['app/[locale]'], 'main')

  expect(existsSync(join(worktree, 'app', '[locale]', 'page.tsx'))).toBe(true)
  expect(existsSync(join(worktree, 'app', 'l', 'page.tsx'))).toBe(false)
})
