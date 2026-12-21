import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PluginService } from '../plugin-service'
import { stageGitUpdateCandidate } from './plugin-git-update-candidate'
import { PluginGitSelfUpdater } from './plugin-git-self-update'
import { readPluginLockfile } from './plugin-install-lockfile-store'
import { installStagedPluginTree } from './plugin-install-staging'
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
    // A manifest version accepted by Orca but outside node-semver's numeric range.
    await writeFile(
      join(server, 'orca-plugin.json'),
      JSON.stringify({
        manifestVersion: 1,
        id: 'demo',
        publisher: 'samples',
        name: 'Demo',
        version: '9007199254740992.0.0',
        pluginApi: 1,
        engines: { orca: '>=1.0.0' },
        contributes: { panels: [{ id: 'demo', title: 'Demo', entry: 'panel.html' }] },
        capabilities: []
      })
    )
    await writeFile(join(server, 'panel.html'), '<p>Demo</p>')
    const tag = await commit('tag')
    git('tag', 'V1.0.0')
    git('tag', '-a', '-m', 'release', 'shared')
    git('checkout', '-q', '-b', 'shared')
    commits = { tag, branch: await commit('branch') }
    git('tag', 'V1.1.0')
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

  it('resolves a branch for a legacy install with a non-SemVer version', async () => {
    const candidate = await stageGitUpdateCandidate(
      {
        options: {
          userDataPath: root,
          hostVersion: '1.4.281',
          isPluginSystemEnabled: () => true,
          getDisabledPlugins: () => [],
          getPluginConsents: () => ({})
        }
      },
      {
        pluginKey: 'samples.demo',
        version: 'nightly',
        source: { kind: 'git', url: REPOSITORY_URL, ref: 'shared', refKind: 'branch' },
        resolvedCommit: commits.tag,
        contentHash: 'a'.repeat(64),
        installedAt: 1,
        consentFingerprint: 'previous'
      }
    )
    try {
      expect(candidate?.resolvedCommit).toBe(commits.branch)
    } finally {
      await candidate?.dispose()
    }
  })

  it.each([
    ['shared', 'branch', 'shared'],
    ['', undefined, 'V1.1.0'],
    ['V1.0.0', 'tag', 'V1.1.0']
  ] as const)(
    'updates changed content from "%s" without a manifest version bump',
    async (ref, refKind, expectedRef) => {
      const pluginsDir = join(root, 'plugins')
      const stagingDir = join(root, 'installed')
      await checkoutPluginGitSource({
        url: REPOSITORY_URL,
        ref: 'main',
        destination: stagingDir,
        workingDirectory: root
      })
      const installed = await installStagedPluginTree({
        pluginsDir,
        stagingDir,
        hostVersion: '1.4.281',
        source: { kind: 'git', url: REPOSITORY_URL, ref, refKind },
        resolvedCommit: commits.tag,
        identity: { publisher: 'samples' }
      })
      if (!installed.ok) {
        throw new Error(installed.error)
      }
      const consents = { 'samples.demo': installed.consentFingerprint }
      const service = new PluginService({
        userDataPath: root,
        hostVersion: '1.4.281',
        isPluginSystemEnabled: () => true,
        getDisabledPlugins: () => [],
        getPluginConsents: () => consents,
        getDevPluginPaths: () => []
      })
      try {
        await service.refresh()
        const updater = new PluginGitSelfUpdater({
          service,
          isCurrentWindow: () => true,
          approve: async (_key, fingerprint) => {
            consents['samples.demo'] = fingerprint
          }
        })
        const candidate = await updater.check('samples.demo', 1)
        if (candidate.status !== 'available') {
          throw new Error(`expected an update, got ${candidate.status}`)
        }
        expect(await updater.request('samples.demo', 1, candidate.candidateId, () => {})).toEqual({
          status: 'updated',
          version: '9007199254740992.0.0'
        })
        expect((await readPluginLockfile(pluginsDir)).plugins['samples.demo']).toMatchObject({
          source: { ref: expectedRef },
          resolvedCommit: commits.branch
        })
      } finally {
        await service.dispose()
      }
    }
  )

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
