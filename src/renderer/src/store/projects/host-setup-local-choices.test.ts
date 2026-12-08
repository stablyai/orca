import { describe, expect, it } from 'vitest'
import type { Project } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { upsertHostSetupProject } from './host-setup-local-choices'

const localRepo: Repo = {
  id: 'repo-local',
  path: '/Users/me/app',
  displayName: 'app',
  badgeColor: '#ff0000',
  addedAt: 1
}
const cloudRepo: Repo = {
  id: 'repo-cloud',
  path: '/vercel/sandbox/project',
  displayName: 'project',
  badgeColor: '#888888',
  addedAt: 2,
  executionHostId: 'runtime:env-1'
}

function project(fields: Partial<Project>): Project {
  return {
    id: 'github:acme/app',
    displayName: 'app',
    sourceRepoIds: ['repo-local'],
    badgeColor: '#ff0000',
    createdAt: 1,
    updatedAt: 1,
    ...fields
  }
}

const existing = project({ localWindowsRuntimePreference: { kind: 'wsl', distro: 'Ubuntu' } })
const fromSandbox = project({
  displayName: 'project',
  sourceRepoIds: ['repo-cloud'],
  badgeColor: '#888888'
})

describe('upsertHostSetupProject', () => {
  it("keeps this computer's colour and Windows runtime choice when a remote host sets the project up", () => {
    const [merged] = upsertHostSetupProject([existing], fromSandbox, [localRepo, cloudRepo], {
      kind: 'runtime'
    })
    expect(merged).toMatchObject({
      displayName: 'app',
      badgeColor: '#ff0000',
      localWindowsRuntimePreference: { kind: 'wsl', distro: 'Ubuntu' },
      sourceRepoIds: ['repo-local', 'repo-cloud']
    })
  })

  it("takes the local setup's row as upstream does", () => {
    const [merged] = upsertHostSetupProject(
      [existing],
      project({ badgeColor: '#00ff00' }),
      [localRepo],
      { kind: 'local' }
    )
    expect(merged.badgeColor).toBe('#00ff00')
    expect(merged.localWindowsRuntimePreference).toBeUndefined()
  })
})
