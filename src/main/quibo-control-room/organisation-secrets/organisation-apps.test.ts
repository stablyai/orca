import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { QuiboProjectSummary } from '../../../shared/quibo/control-room-types'
import { organisationAppIds, type OrganisationAppsHost } from './organisation-apps'

const git = promisify(execFile)
let folder: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'quibo-fork-'))
  await git('git', ['init', '-q', folder])
  await git('git', ['-C', folder, 'remote', 'add', 'origin', 'git@github.com:acme/shop.git'])
  await git('git', ['-C', folder, 'remote', 'add', 'upstream', 'https://github.com/maker/kit.git'])
})
afterEach(() => rm(folder, { recursive: true }))

const app = (remote: string): QuiboProjectSummary => ({
  id: 'p1',
  name: 'app',
  branch: null,
  liveSessions: 0,
  repo: { remote, path: null }
})

it('knows a fork by its origin, so the organisation of the upstream gets no hold of it', async () => {
  const host: OrganisationAppsHost = {
    listVisibleRepos: () => [
      {
        id: 'fork',
        path: folder,
        displayName: 'kit',
        badgeColor: '',
        addedAt: 0,
        // How Orca describes a checkout that has both remotes.
        gitRemoteIdentity: {
          canonicalKey: 'github.com/maker/kit',
          remoteName: 'upstream',
          remoteUrl: 'https://github.com/maker/kit.git'
        }
      }
    ],
    listVisibleProjectHostSetups: () => [
      {
        id: 'setup',
        hostId: 'local',
        repoId: 'fork',
        projectId: 'fork-project',
        path: folder,
        displayName: 'kit',
        setupState: 'ready',
        setupMethod: 'imported-existing-folder',
        createdAt: 0,
        updatedAt: 0
      }
    ]
  }
  const appsOf = (remote: string) =>
    organisationAppIds({ online: true, projects: [app(remote)] }, host)

  expect(await appsOf('github.com/maker/kit')).toEqual([])
  expect(await appsOf('github.com/acme/shop')).toEqual(['fork-project'])
})
