import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { parsePluginGitInstallInput } from '../../../shared/plugins/installation/plugin-git-install-input'
import { resolvePluginGitSource } from './plugin-git-ref-resolution'
import { checkoutPluginGitSource } from './plugin-git-repository'

it('installs the selected fully qualified branch or annotated tag when their names collide', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-qualified-plugin-ref-'))
  const repository = join(root, 'server')
  const git = (...args: string[]): string =>
    execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8' }).trim()
  const identity = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test']
  try {
    execFileSync('git', ['init', '--quiet', repository])
    await writeFile(join(repository, 'version.txt'), 'tag release')
    git('add', '.')
    git(...identity, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'tag release')
    git(...identity, '-c', 'tag.gpgsign=false', 'tag', '-a', 'shared', '-m', 'release')
    const tagCommit = git('rev-parse', 'HEAD')
    await writeFile(join(repository, 'version.txt'), 'branch work')
    git(...identity, '-c', 'commit.gpgsign=false', 'commit', '-qam', 'branch work')
    git('branch', 'shared')
    const branchCommit = git('rev-parse', 'HEAD')

    const shim = join(__dirname, '../catalog/plugin-private-marketplace-ssh-shim.cjs')
    vi.stubEnv(
      'GIT_SSH_COMMAND',
      `"${process.execPath.replaceAll('\\', '/')}" "${shim.replaceAll('\\', '/')}"`
    )
    vi.stubEnv('GIT_SSH_VARIANT', 'ssh')
    vi.stubEnv('ORCA_TEST_SSH_REPOSITORIES', JSON.stringify({ '/plugin.git': repository }))

    for (const [namespace, kind, commit, contents] of [
      ['heads', 'branch', branchCommit, 'branch work'],
      ['tags', 'tag', tagCommit, 'tag release']
    ]) {
      const ref = `refs/${namespace}/shared`
      const input = parsePluginGitInstallInput(`ssh://git@orca.test/plugin.git#${ref}`)
      expect(input.ok).toBe(true)
      if (!input.ok) {
        throw new Error(input.reason)
      }
      const resolution = await resolvePluginGitSource(input)
      expect(resolution).toMatchObject({ ok: true, kind, ref, commit })
      const destination = join(root, namespace)
      const installed = await checkoutPluginGitSource({
        ...input,
        destination,
        workingDirectory: root
      })
      expect(installed).toBe(commit)
      expect(await readFile(join(destination, 'version.txt'), 'utf8')).toBe(contents)
    }
  } finally {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})
