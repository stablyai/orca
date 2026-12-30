import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { mergeProjectHostSetupCompatibilityState } from './project-host-compatibility'
import { mergeProjectCompatibilityProject } from '../../../shared/project/catalog/project-compatibility-merge'
import { githubAvatarIcon } from '../../../shared/repository/appearance/repo-icon'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { fixtureGit } from '../../github/client/lookup/tracked-upstream-worktrees.test-support'
import { RuntimeRepositoryForkBackfill } from '../../runtime/repositories/runtime-repository-fork-backfill'
import { closeTestStores, createStore, testState, writeDataFile } from '../persistence-test-harness'

const gh = vi.hoisted(() => ({ repoView: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: async () => ({ stdout: gh.repoView, stderr: '' })
}))

function makeRepo(overrides: Partial<Repo> = {}): Repo {
  return {
    id: 'repo-1',
    path: '/tmp/repo-1',
    displayName: 'repo-1',
    badgeColor: '#146c54',
    addedAt: 1000,
    ...overrides
  }
}

describe('Project persistence invariants', () => {
  it('keeps a project group icon across a reload and drops one a newer build wrote', async () => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-group-icon-'))
    try {
      const store = createStore()
      const kept = store.createProjectGroup({ name: 'Kept', createdFrom: 'manual' })
      const cleared = store.createProjectGroup({ name: 'Cleared', createdFrom: 'manual' })
      const newer = store.createProjectGroup({ name: 'Newer', createdFrom: 'manual' })
      store.updateProjectGroup(kept.id, { icon: { type: 'emoji', emoji: '🚀' } })
      store.updateProjectGroup(cleared.id, { icon: { type: 'lucide', name: 'Rocket' } })
      store.updateProjectGroup(cleared.id, { icon: null })
      Object.assign(newer, { icon: { type: 'hologram' } })
      store.flush()

      const reloaded = createStore().getProjectGroups()
      expect(Object.fromEntries(reloaded.map(({ name, icon }) => [name, icon]))).toStrictEqual({
        Kept: { type: 'emoji', emoji: '🚀' },
        Cleared: undefined,
        Newer: undefined
      })
    } finally {
      await closeTestStores()
      await removeTempDirs([testState.dir])
    }
  })

  it('carries user-authored members, config, and shortCode through repo->github identity succession', () => {
    const prior: Project = {
      id: 'repo:repo-1',
      displayName: 'acme',
      badgeColor: '#146c54',
      shortCode: 'ACME',
      members: [{ id: 'm1', displayName: 'api', kind: 'git', repoId: 'repo-1' }],
      config: { secretDeclarations: [{ name: 'DATABASE_URL', required: true }] },
      configUpdatedAt: 5000,
      sourceRepoIds: ['repo-1'],
      createdAt: 1000,
      updatedAt: 5000
    }

    const promotedRepo = makeRepo({
      id: 'repo-1',
      upstream: { owner: 'acme', repo: 'api' }
    })

    const merged = mergeProjectHostSetupCompatibilityState(
      { projects: [prior], projectHostSetups: [] },
      [promotedRepo]
    )

    const promoted = merged.projects.find((p) => p.id === 'github:acme/api')
    expect(promoted).toBeDefined()
    expect(promoted?.shortCode).toBe('ACME')
    expect(promoted?.members).toEqual(prior.members)
    expect(promoted?.config).toEqual(prior.config)
    expect(promoted?.configUpdatedAt).toBe(5000)
  })

  it('prevents a stale host overlay from clobbering newer portable config in cross-host merge', () => {
    const newer: Project = {
      id: 'github:acme/app',
      displayName: 'app',
      badgeColor: '#146c54',
      shortCode: 'APP',
      config: { agentDefaults: { model: 'claude-fable-5-2' } },
      configUpdatedAt: 9000,
      sourceRepoIds: ['r1'],
      createdAt: 1000,
      updatedAt: 9000
    }
    const staleOverlay: Project = {
      id: 'github:acme/app',
      displayName: 'app',
      badgeColor: '#146c54',
      shortCode: 'OLD',
      config: { agentDefaults: { model: 'old-model' } },
      configUpdatedAt: 3000,
      sourceRepoIds: ['r2'],
      createdAt: 1000,
      updatedAt: 9500
    }

    const merged = mergeProjectCompatibilityProject(newer, staleOverlay)
    expect(merged.shortCode).toBe('APP')
    expect(merged.config).toEqual({ agentDefaults: { model: 'claude-fable-5-2' } })
    expect(merged.configUpdatedAt).toBe(9000)
    expect(merged.sourceRepoIds).toEqual(['r1', 'r2'])
  })

  it.each([
    [
      'a fork',
      '{"isFork":true,"parent":{"name":"r","owner":{"login":"parent"}}}',
      'parent',
      'www.github.com/o/r',
      'origin'
    ],
    ['not a fork', '{"isFork":false,"parent":null}', 'o', 'www.github.com/o/r', 'origin'],
    [
      'keyed by a GitLab upstream',
      '{"isFork":false,"parent":null}',
      'o',
      'gitlab.com/p/r',
      'upstream'
    ]
  ])(
    'keeps a saved project with a www.github.com origin and its settings when it is %s',
    async (_, repoView, siblingOwner, canonicalKey, remoteName) => {
      gh.repoView = repoView
      testState.dir = mkdtempSync(join(tmpdir(), 'orca-www-project-'))
      try {
        const path = join(testState.dir, 'r')
        const originUrl = 'https://www.github.com/o/r.git'
        const remoteUrl = `https://${canonicalKey}.git`
        mkdirSync(path)
        fixtureGit(path, 'init', '--quiet')
        fixtureGit(path, 'remote', 'add', 'origin', originUrl)
        if (remoteName !== 'origin') {
          fixtureGit(path, 'remote', 'add', remoteName, remoteUrl)
        }
        const sibling = { owner: siblingOwner, repo: 'r' }
        const saved = { displayName: 'r', badgeColor: '#146c54', createdAt: 1000, updatedAt: 1000 }
        writeDataFile({
          ...getDefaultPersistedState(testState.dir),
          repos: [
            makeRepo({
              id: 'www',
              path,
              gitRemoteIdentity: { canonicalKey, remoteName, remoteUrl }
            }),
            makeRepo({ id: 'plain', upstream: sibling, repoIcon: githubAvatarIcon(sibling) })
          ],
          projects: [
            {
              ...saved,
              id: `git:${canonicalKey}`,
              shortCode: 'WWW',
              config: { envVars: { FROM: 'www' } },
              sourceRepoIds: ['www']
            },
            {
              ...saved,
              id: `github:${siblingOwner}/r`,
              shortCode: 'PLAIN',
              sourceRepoIds: ['plain']
            }
          ]
        })
        const store = createStore()

        await new RuntimeRepositoryForkBackfill(
          () => store,
          () => {}
        ).run()

        expect(
          store.getProjects().map(({ id, shortCode, config }) => [id, shortCode, config?.envVars])
        ).toEqual([
          [`git:${canonicalKey}`, 'WWW', { FROM: 'www' }],
          [`github:${siblingOwner}/r`, 'PLAIN', undefined]
        ])
      } finally {
        await closeTestStores()
        await removeTempDirs([testState.dir])
      }
    }
  )
})
