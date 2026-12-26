import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import {
  closeTestStores,
  createStore,
  makeProject,
  makeRepo,
  testState,
  writeDataFile
} from '../../persistence-test-harness'
import { migrateLegacyRemoteProjectIds } from './bitbucket-ssh-project-id-migration'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

function bitbucketRepo(id: string, canonicalKey: string) {
  return makeRepo({
    id,
    path: `/src/${id}`,
    gitRemoteIdentity: { canonicalKey, remoteName: 'origin', remoteUrl: `git@${canonicalKey}` }
  })
}

function ipv6Repo(id: string, canonicalKey: string) {
  return makeRepo({
    id,
    path: `/src/${id}`,
    gitRemoteIdentity: {
      canonicalKey,
      remoteName: 'origin',
      remoteUrl: 'git@[2001:db8::1]:team/repo.git'
    }
  })
}

describe('migrateLegacyRemoteProjectIds', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-bitbucket-ssh-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('re-keys saved ssh.bitbucket.org remotes and bot projects once', () => {
    const state: Pick<PersistedState, 'repos' | 'projects' | 'bots' | 'botsNewerAgents'> = {
      repos: [
        bitbucketRepo('ssh', 'ssh.bitbucket.org/ws/repo'),
        bitbucketRepo('altssh', 'altssh.bitbucket.org/ws/other'),
        bitbucketRepo('gitlab', 'gitlab.com/ws/repo')
      ],
      projects: [],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only projectId is read
      bots: [
        { id: 'b1', projectId: 'git:ssh.bitbucket.org/ws/repo' },
        { id: 'b2', projectId: 'github:ws/repo' }
      ] as PersistedState['bots'],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only projectId is read
      botsNewerAgents: [
        { id: 'b3', projectId: 'git:altssh.bitbucket.org/ws/other' }
      ] as PersistedState['bots']
    }

    expect(migrateLegacyRemoteProjectIds(state)).toBe(true)
    expect(state.repos.map((repo) => repo.gitRemoteIdentity?.canonicalKey)).toEqual([
      'bitbucket.org/ws/repo',
      'bitbucket.org/ws/other',
      'gitlab.com/ws/repo'
    ])
    expect(state.bots?.map((bot) => bot.projectId)).toEqual([
      'git:bitbucket.org/ws/repo',
      'github:ws/repo'
    ])
    expect(state.botsNewerAgents?.map((bot) => bot.projectId)).toEqual([
      'git:bitbucket.org/ws/other'
    ])
    expect(migrateLegacyRemoteProjectIds(state)).toBe(false)
  })

  it('keeps settings from both projects when SSH and HTTPS clones had one each', () => {
    writeDataFile({
      ...getDefaultPersistedState(testState.dir),
      repos: [
        bitbucketRepo('r1', 'ssh.bitbucket.org/ws/repo'),
        bitbucketRepo('r2', 'bitbucket.org/ws/repo')
      ],
      projects: [
        makeProject({
          id: 'git:ssh.bitbucket.org/ws/repo',
          shortCode: 'SSH',
          localWindowsRuntimePreference: { kind: 'windows-host' },
          config: { envVars: { FROM: 'ssh' }, instructionsPath: 'AGENTS.md' },
          sourceRepoIds: ['r1']
        }),
        makeProject({
          id: 'git:bitbucket.org/ws/repo',
          shortCode: 'WEB',
          config: { envVars: { FROM: 'web' } },
          sourceRepoIds: ['r2']
        })
      ]
    })

    const projects = createStore().getProjects()

    expect(
      projects.map((project) => [
        project.id,
        project.shortCode,
        project.localWindowsRuntimePreference,
        project.config
      ])
    ).toEqual([
      [
        'git:bitbucket.org/ws/repo',
        'WEB',
        { kind: 'windows-host' },
        { envVars: { FROM: 'web' }, instructionsPath: 'AGENTS.md' }
      ]
    ])
  })

  it('keeps settings and bots of two clones saved under the legacy bracketed IPv6 key', () => {
    writeDataFile({
      ...getDefaultPersistedState(testState.dir),
      repos: [ipv6Repo('r1', '[2001/db8::1]:team/repo'), ipv6Repo('r2', '[2001/db8::1]:team/repo')],
      projects: [
        makeProject({
          id: 'git:[2001/db8::1]:team/repo',
          shortCode: 'SIX',
          config: { envVars: { FROM: 'legacy' } },
          sourceRepoIds: ['r1', 'r2']
        })
      ],
      bots: [makeTestBot({ projectId: 'git:[2001/db8::1]:team/repo' })]
    })

    const store = createStore()

    expect(
      store.getProjects().map((project) => [project.id, project.shortCode, project.config])
    ).toEqual([['git:[2001:db8::1]/team/repo', 'SIX', { envVars: { FROM: 'legacy' } }]])
    expect(store.getBots().map((bot) => bot.projectId)).toEqual(['git:[2001:db8::1]/team/repo'])
  })

  it('merges a legacy bracketed IPv6 project into the current one saved next to it', () => {
    writeDataFile({
      ...getDefaultPersistedState(testState.dir),
      repos: [ipv6Repo('r1', '[2001/db8::1]:team/repo'), ipv6Repo('r2', '[2001:db8::1]/team/repo')],
      projects: [
        makeProject({
          id: 'git:[2001/db8::1]:team/repo',
          shortCode: 'SIX',
          config: { envVars: { FROM: 'legacy' } },
          sourceRepoIds: ['r1']
        }),
        makeProject({ id: 'git:[2001:db8::1]/team/repo', sourceRepoIds: ['r2'] })
      ]
    })

    expect(
      createStore()
        .getProjects()
        .map((project) => [project.id, project.shortCode, project.config])
    ).toEqual([['git:[2001:db8::1]/team/repo', 'SIX', { envVars: { FROM: 'legacy' } }]])
  })
})
