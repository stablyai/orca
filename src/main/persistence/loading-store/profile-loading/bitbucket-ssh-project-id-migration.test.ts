import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
import { migrateBitbucketSshProjectIds } from './bitbucket-ssh-project-id-migration'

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

describe('migrateBitbucketSshProjectIds', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-bitbucket-ssh-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('re-keys saved ssh.bitbucket.org remotes and bot projects once', () => {
    const state: Pick<PersistedState, 'repos' | 'bots'> = {
      repos: [
        bitbucketRepo('ssh', 'ssh.bitbucket.org/ws/repo'),
        bitbucketRepo('altssh', 'altssh.bitbucket.org/ws/other'),
        bitbucketRepo('gitlab', 'gitlab.com/ws/repo')
      ],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only projectId is read
      bots: [
        { id: 'b1', projectId: 'git:ssh.bitbucket.org/ws/repo' },
        { id: 'b2', projectId: 'github:ws/repo' }
      ] as PersistedState['bots']
    }

    expect(migrateBitbucketSshProjectIds(state)).toBe(true)
    expect(state.repos.map((repo) => repo.gitRemoteIdentity?.canonicalKey)).toEqual([
      'bitbucket.org/ws/repo',
      'bitbucket.org/ws/other',
      'gitlab.com/ws/repo'
    ])
    expect(state.bots?.map((bot) => bot.projectId)).toEqual([
      'git:bitbucket.org/ws/repo',
      'github:ws/repo'
    ])
    expect(migrateBitbucketSshProjectIds(state)).toBe(false)
  })

  it('loads a project saved under git:ssh.bitbucket.org as git:bitbucket.org with its settings', () => {
    writeDataFile({
      ...getDefaultPersistedState(testState.dir),
      repos: [bitbucketRepo('r1', 'ssh.bitbucket.org/ws/repo')],
      projects: [
        makeProject({ id: 'git:ssh.bitbucket.org/ws/repo', shortCode: 'RP', sourceRepoIds: ['r1'] })
      ]
    })

    const projects = createStore().getProjects()

    expect(projects.map((project) => [project.id, project.shortCode])).toEqual([
      ['git:bitbucket.org/ws/repo', 'RP']
    ])
  })
})
