import { describe, expect, it, vi } from 'vitest'
import type { ProjectMember } from '../../../../../shared/project/project-types'
import { REPO_SEARCH_REFS_MAX_LIMIT } from '../../../../../shared/git/refs/repo-search-limits'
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

  it('finds a qualified local branch without accepting a same-named remote branch', async () => {
    const result = await findUnknownMemberBaseBranches({
      members,
      overrides: { api: 'refs/heads/main', web: 'refs/heads/main' },
      resolveHostId: () => 'local',
      search: async (_host, repo, query) => {
        const refs = repo === 'repo-api' ? ['refs/heads/main'] : ['refs/remotes/origin/main']
        return refs.filter((ref) => ref.replace(/^refs\/(heads|remotes)\//, '').includes(query))
      }
    })
    expect(result).toEqual(new Set(['web']))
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

  it('does not flag a commit id, which a branch search never lists', async () => {
    const { result } = run({ api: 'a1b2c3d4e5f6' })
    expect(await result).toEqual(new Set())
  })

  it('does not flag an explicit tag ref, which a branch search never lists', async () => {
    const { result } = run({ api: 'refs/tags/v1.2.0', web: 'refs/heads/v1.2.0' })
    expect(await result).toEqual(new Set(['web']))
  })

  it('does not flag a miss when the result page was full', async () => {
    const full = Array.from(
      { length: REPO_SEARCH_REFS_MAX_LIMIT },
      (_, index) => `feature/main-${index}`
    )
    const result = await findUnknownMemberBaseBranches({
      members,
      overrides: { api: 'main-x' },
      resolveHostId: () => 'local',
      search: async () => full
    })
    expect(result).toEqual(new Set())
  })

  it('does not flag an empty result from a repo that lists no branches at all', async () => {
    const result = await findUnknownMemberBaseBranches({
      members,
      overrides: { api: 'whatever' },
      resolveHostId: () => 'local',
      search: async () => []
    })
    expect(result).toEqual(new Set())
  })
})
