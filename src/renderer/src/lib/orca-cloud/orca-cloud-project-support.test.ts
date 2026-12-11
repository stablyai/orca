import { describe, expect, it } from 'vitest'
import type { Project } from '../../../../shared/project/project-types'
import {
  isMultiRepoProject,
  orcaCloudMultiRepoReason,
  resolveSelectedProject
} from './orca-cloud-project-support'

function project(id: string, members: number, sourceRepoIds: string[] = []): Project {
  return {
    id,
    displayName: id,
    badgeColor: '#888888',
    sourceRepoIds,
    createdAt: 1,
    updatedAt: 1,
    members: Array.from({ length: members }, (_, i) => ({
      id: `${id}-m${i}`,
      displayName: `repo-${i}`,
      kind: 'git' as const
    }))
  }
}

describe('Orca Cloud and multi-repo projects', () => {
  const multi = project('multi', 2, ['folder-root'])
  const single = project('single', 1, ['repo-a'])
  const projects = [multi, single]

  it('counts a project with more than one repository as multi-repo', () => {
    expect(isMultiRepoProject(multi)).toBe(true)
    expect(isMultiRepoProject(single)).toBe(false)
    expect(isMultiRepoProject({ members: [] })).toBe(false)
    expect(isMultiRepoProject(null)).toBe(false)
  })

  it('finds the project from a project id, a host setup, or a source repo', () => {
    expect(resolveSelectedProject(projects, [], 'multi')).toBe(multi)
    expect(
      resolveSelectedProject(projects, [{ repoId: 'repo-x', projectId: 'multi' }], 'repo-x')
    ).toBe(multi)
    expect(resolveSelectedProject(projects, [], 'repo-a')).toBe(single)
    expect(resolveSelectedProject(projects, [], 'nothing')).toBeNull()
    expect(resolveSelectedProject(projects, [], null)).toBeNull()
  })

  it('says plainly why Orca Cloud is unavailable', () => {
    expect(orcaCloudMultiRepoReason((_key, fallback) => fallback)).toBe(
      'Orca Cloud can’t run multi-repo projects yet'
    )
  })
})
