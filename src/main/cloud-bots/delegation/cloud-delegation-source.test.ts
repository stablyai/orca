import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveDelegationSource, type DelegationGit } from './cloud-delegation-source'

const SLUG = { owner: 'acme', repo: 'app' }

describe('a delegation names an exact, pushed commit', () => {
  let dir: string
  let git: DelegationGit
  const run = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cloud-delegation-src-'))
    run('init', '-q', '-b', 'main')
    run('config', 'user.email', 'test@example.com')
    run('config', 'user.name', 'Test')
    writeFileSync(join(dir, 'a.txt'), 'a')
    run('add', '.')
    run('commit', '-q', '-m', 'first')
    git = async (args) => run(...args)
  })

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('refuses a commit only on this computer, with how to push it', async () => {
    await expect(
      resolveDelegationSource({ repoLabel: 'app', slug: SLUG, git })
    ).rejects.toMatchObject({
      code: 'cloud_ref_unpushed',
      data: { effectsApplied: false, pushHint: 'git push -u origin main' }
    })
  })

  it('takes the commit once a remote-tracking ref contains it', async () => {
    const head = run('rev-parse', 'HEAD')
    run('update-ref', 'refs/remotes/origin/main', head)
    await expect(resolveDelegationSource({ repoLabel: 'app', slug: SLUG, git })).resolves.toEqual({
      slug: 'acme/app',
      repoUrl: 'https://github.com/acme/app.git',
      ref: 'HEAD',
      commit: head
    })
  })

  it('refuses a local commit on top of a pushed one', async () => {
    run('update-ref', 'refs/remotes/origin/main', run('rev-parse', 'HEAD'))
    writeFileSync(join(dir, 'b.txt'), 'b')
    run('add', '.')
    run('commit', '-q', '-m', 'local only')
    await expect(
      resolveDelegationSource({ repoLabel: 'app', slug: SLUG, git })
    ).rejects.toMatchObject({
      code: 'cloud_ref_unpushed'
    })
  })

  it('resolves --base-branch through origin when there is no local branch of that name', async () => {
    const head = run('rev-parse', 'HEAD')
    run('update-ref', 'refs/remotes/origin/release', head)
    await expect(
      resolveDelegationSource({ repoLabel: 'app', slug: SLUG, ref: 'release', git })
    ).resolves.toMatchObject({ ref: 'release', commit: head })
  })

  it('refuses a project with no GitHub remote', async () => {
    await expect(
      resolveDelegationSource({ repoLabel: 'app', slug: null, git })
    ).rejects.toMatchObject({
      code: 'cloud_repo_unsupported'
    })
  })
})
