import { describe, expect, it, vi } from 'vitest'
import type { ProjectMember } from '../../../../../shared/project/project-types'
import { findUnknownMemberBaseBranches } from './member-base-branch-validation'

const members: ProjectMember[] = [
  { id: 'api', displayName: 'api', kind: 'git', repoId: 'repo-api', defaultRemote: 'origin' },
  { id: 'web', displayName: 'web', kind: 'git', repoId: 'repo-web' },
  { id: 'docs', displayName: 'docs', kind: 'git' }
]

const refsByRepo: Record<string, string[]> = {
  'repo-api': ['main', 'origin/main', 'origin/release/1'],
  'repo-web': ['main']
}

function run(overrides: Record<string, string>) {
  const search = vi.fn(async (_host: string, repoId: string, query: string) =>
    (refsByRepo[repoId] ?? []).filter((ref) => ref.includes(query))
  )
  return {
    search,
    result: findUnknownMemberBaseBranches({
      members,
      overrides,
      resolveHostId: () => 'local',
      search
    })
  }
}

describe('findUnknownMemberBaseBranches', () => {
  it('flags only the member whose override matches no branch of its own repo', async () => {
    const { result } = run({ api: 'main', web: 'not-a-real-branch' })
    expect(await result).toEqual(new Set(['web']))
  })

  it('accepts a remote-qualified ref and a short name that exists only on the remote', async () => {
    const { result } = run({ api: 'origin/main', web: 'main' })
    expect(await result).toEqual(new Set())
    const remoteOnly = run({ api: 'release/1' })
    expect(await remoteOnly.result).toEqual(new Set())
  })

  it('does not accept a mere prefix of an existing branch', async () => {
    const { result } = run({ api: 'mai' })
    expect(await result).toEqual(new Set(['api']))
  })

  it('skips blank overrides and members that cannot be searched', async () => {
    const { result, search } = run({ api: '  ', docs: 'nope' })
    expect(await result).toEqual(new Set())
    expect(search).not.toHaveBeenCalled()
  })

  it('does not flag a member when the host search fails', async () => {
    const result = await findUnknownMemberBaseBranches({
      members,
      overrides: { api: 'whatever' },
      resolveHostId: () => 'local',
      search: async () => {
        throw new Error('host offline')
      }
    })
    expect(result).toEqual(new Set())
  })
})
