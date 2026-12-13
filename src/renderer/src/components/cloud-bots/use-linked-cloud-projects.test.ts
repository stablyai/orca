import { describe, expect, it } from 'vitest'
import type { Project } from '../../../../shared/project/project-types'
import type { RepoOptionEnvironment } from './cloud-bot-repo-options'
import { defaultEnvironment } from './use-cloud-bot-new-bot-form'
import { linkedCloudProjects } from './use-linked-cloud-projects'

function project(id: string, cloudId?: string): Pick<Project, 'id' | 'cloudTarget'> {
  if (!cloudId) {
    return { id }
  }
  return {
    id,
    cloudTarget: {
      kind: 'orca-cloud',
      projectId: cloudId,
      machineSize: 'standard',
      secretProviderMode: 'cloud-vault'
    }
  }
}

function env(
  environmentId: string,
  patch: { hasSecrets?: boolean; activeBuildId?: string | null } = {}
): RepoOptionEnvironment {
  return {
    environmentId,
    name: environmentId,
    hasSecrets: patch.hasSecrets ?? false,
    activeBuildId: patch.activeBuildId ?? null,
    machineSize: 'standard'
  }
}

const repo = (environments: RepoOptionEnvironment[]) => ({ environments })

describe('linkedCloudProjects', () => {
  it('maps each Cloud project id to its desktop project, first one wins', () => {
    const map = linkedCloudProjects([project('a', 'env_1'), project('b'), project('c', 'env_1')])
    expect([...map.entries()].map(([id, entry]) => [id, entry.id])).toEqual([['env_1', 'a']])
  })
})

describe('defaultEnvironment', () => {
  it('prefers the linked project’s Cloud project over the first built environment', () => {
    const options = repo([env('env_built', { activeBuildId: 'b1' }), env('env_project')])
    expect(defaultEnvironment(options, new Set(['env_project']))?.environmentId).toBe('env_project')
    expect(defaultEnvironment(options)?.environmentId).toBe('env_built')
  })

  it('never defaults to an environment with secrets where grants can’t be made', () => {
    const options = repo([env('env_project', { hasSecrets: true }), env('env_other')])
    expect(defaultEnvironment(options, new Set(['env_project']))?.environmentId).toBe('env_other')
  })

  it('defaults to the linked project built with secrets where grants can be made on the create', () => {
    const options = repo([env('env_project', { hasSecrets: true }), env('env_other')])
    expect(defaultEnvironment(options, new Set(['env_project']), true)?.environmentId).toBe(
      'env_project'
    )
    // Unlinked: still the first one without secrets.
    expect(defaultEnvironment(options, new Set(), true)?.environmentId).toBe('env_other')
  })
})
