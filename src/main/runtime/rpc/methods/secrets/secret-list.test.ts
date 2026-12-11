import { describe, expect, it } from 'vitest'
import type { Project } from '../../../../../shared/project/project-types'
import { declarationsForRepo, secretList } from './secret-list'

function project(
  id: string,
  repoIds: string[],
  names: string[]
): Pick<Project, 'id' | 'sourceRepoIds' | 'members' | 'config'> {
  return {
    id,
    sourceRepoIds: repoIds,
    config: { secretDeclarations: names.map((name) => ({ name, required: name !== 'OPTIONAL' })) }
  }
}

describe('secretList', () => {
  it('lists declared names with "has a value" from the session env, and session names the project doesn’t declare', () => {
    const entries = secretList(
      [
        { name: 'DB_URL', description: 'Test database' },
        { name: 'OPTIONAL', required: false },
        { name: 'ORCA_SECRET', required: true }
      ],
      new Set(['DB_URL', 'SENTRY_DSN', 'ANTHROPIC_API_KEY', 'ORCA_SESSION_ENV_NAMES'])
    )
    expect(entries).toEqual([
      {
        name: 'DB_URL',
        hasValue: true,
        declared: true,
        required: true,
        description: 'Test database'
      },
      { name: 'OPTIONAL', hasValue: false, declared: true, required: false },
      { name: 'SENTRY_DSN', hasValue: true, declared: false, required: false }
    ])
  })
})

describe('declarationsForRepo', () => {
  it('reads the one project that owns the repo, and none when several do', () => {
    const projects = [
      project('p1', ['r1'], ['A']),
      project('p2', ['r2'], ['B']),
      project('p3', ['r2'], ['C'])
    ]
    expect(declarationsForRepo(projects, 'r1').map((decl) => decl.name)).toEqual(['A'])
    expect(declarationsForRepo(projects, 'r2')).toEqual([])
    expect(declarationsForRepo(projects, null)).toEqual([])
  })
})
