import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolvePluginGitSource } from './plugin-git-ref-resolution'
import { checkoutPluginGitSource } from './plugin-git-repository'

const SHIM = join(__dirname, '../catalog/plugin-private-marketplace-ssh-shim.cjs')
const REPOSITORY_URL = 'ssh://git@orca.test/plugin.git'

let root: string
let commits: { branch: string; tag: string }

describe('fully qualified plugin Git refs', () => {
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-qualified-ref-'))
    const server = join(root, 'server')
    const identity = ['user.name=t', 'user.email=t@t', 'commit.gpgsign=false', 'tag.gpgsign=false']
    const git = (...args: string[]): string =>
      execFileSync('git', ['-C', server, ...identity.flatMap((c) => ['-c', c]), ...args], {
        encoding: 'utf8'
      }).trim()
    execFileSync('git', ['init', '--quiet', '--initial-branch=main', server])
    const commit = async (content: string): Promise<string> => {
      await writeFile(join(server, 'source.txt'), content)
      git('add', '.')
      git('commit', '-qm', content)
      return git('rev-parse', 'HEAD')
    }
    const tag = await commit('tag')
    git('tag', '-a', '-m', 'release', 'shared')
    git('checkout', '-q', '-b', 'shared')
    commits = { tag, branch: await commit('branch') }
    git('checkout', '-q', 'main')
    const node = process.execPath.replaceAll('\\', '/')
    vi.stubEnv('GIT_SSH_COMMAND', `"${node}" "${SHIM.replaceAll('\\', '/')}"`)
    vi.stubEnv('GIT_SSH_VARIANT', 'ssh')
    vi.stubEnv('ORCA_TEST_SSH_REPOSITORIES', JSON.stringify({ '/plugin.git': server }))
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })

  it.each([
    ['refs/heads/shared', 'branch', 'branch'],
    ['refs/tags/shared', 'tag', 'tag']
  ] as const)('installs %s from its own namespace', async (ref, kind, content) => {
    const resolution = await resolvePluginGitSource({ url: REPOSITORY_URL, ref })
    expect(resolution).toEqual({ ok: true, url: REPOSITORY_URL, kind, ref, commit: commits[kind] })

    const destination = join(root, `checkout-${kind}`)
    const commit = await checkoutPluginGitSource({
      url: REPOSITORY_URL,
      ref,
      destination,
      workingDirectory: root
    })

    expect(commit).toBe(commits[kind])
    expect(await readFile(join(destination, 'source.txt'), 'utf8')).toBe(content)
  })
})
