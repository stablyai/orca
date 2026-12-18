import { describe, expect, it } from 'vitest'
import {
  admitGitLabDetailRead,
  buildGitLabDetailReadOwnerKey,
  commitGitLabDetailReadOwner,
  createGitLabDetailReadOwner,
  isLatestGitLabDetailRead,
  keepsGitLabDetailStateOnPushTargetOnlyChange,
  releaseGitLabDetailReadLoading,
  retireGitLabDetailReadOwner,
  type GitLabDetailReadOwnerInput
} from './gitlab-detail-read-owner'
import {
  buildChecksPanelGitStatusContextKey,
  isChecksPanelPushTargetOnlyContextChange
} from './checks-panel-git-status-snapshot'

const base: GitLabDetailReadOwnerInput = {
  repoId: 'repo-1',
  repoPath: '/fixture/repo',
  repoExecutionHostId: null,
  repoConnectionId: null,
  worktreeId: 'wt-a',
  worktreeHostId: undefined,
  worktreeRuntimeOwnerEnvironmentId: undefined,
  copyHostId: null,
  runtimeEnvironmentId: null,
  localExecutionScope: 'host',
  branch: 'feature',
  hostedReviewCacheKey: 'hosted',
  review: { provider: 'gitlab', number: 7, headSha: 'sha-a', url: 'https://gitlab.example/g/p/7' }
}

function committed(key = buildGitLabDetailReadOwnerKey(base)) {
  const owner = createGitLabDetailReadOwner()
  commitGitLabDetailReadOwner(owner, key)
  return { owner, key }
}

describe('GitLab detail read owner key', () => {
  it('separates host twins, projects, selections and the pre-selection marker', () => {
    const key = buildGitLabDetailReadOwnerKey(base)
    const variants: Partial<GitLabDetailReadOwnerInput>[] = [
      { repoConnectionId: 'conn-b' },
      { worktreeHostId: 'ssh:conn-b' },
      { copyHostId: 'ssh:conn-b' },
      { localExecutionScope: 'wsl:Ubuntu' },
      { worktreeId: 'wt-b' },
      { branch: 'other' },
      { hostedReviewCacheKey: 'hosted-b' },
      { review: { ...base.review!, number: 8 } },
      { review: { ...base.review!, headSha: undefined } },
      { review: { ...base.review!, url: 'https://gitlab.example/fork/p/7' } },
      { review: { provider: 'github', number: 7 } },
      { review: null }
    ]
    const keys = variants.map((variant) => buildGitLabDetailReadOwnerKey({ ...base, ...variant }))
    expect(new Set([key, ...keys]).size).toBe(variants.length + 1)
  })

  it('ignores a non-GitLab review number', () => {
    const github = (number: number): string =>
      buildGitLabDetailReadOwnerKey({ ...base, review: { provider: 'github', number } })
    expect(github(1)).toBe(github(2))
  })
})

describe('GitLab detail read ordering', () => {
  it('retires a pending read when only the project path on the same host changes', () => {
    const projectKey = (path: string): string =>
      buildGitLabDetailReadOwnerKey({
        ...base,
        review: { ...base.review!, gitlabProject: { host: 'gitlab.example', path } }
      })
    const { owner, key } = committed(projectKey('group/project-a'))
    const older = admitGitLabDetailRead(owner, key)!
    expect(isLatestGitLabDetailRead(owner, older)).toBe(true)

    retireGitLabDetailReadOwner(owner)
    const next = projectKey('group/project-b')
    expect(commitGitLabDetailReadOwner(owner, next)).toEqual({
      ownerChanged: true,
      clearLoading: true
    })
    expect(isLatestGitLabDetailRead(owner, older)).toBe(false)
    expect(releaseGitLabDetailReadLoading(owner, older)).toBe(false)
    expect(isLatestGitLabDetailRead(owner, admitGitLabDetailRead(owner, next)!)).toBe(true)
  })

  it('lets only the latest admission publish, and a newer failure never restores an older one', () => {
    const { owner, key } = committed()
    const older = admitGitLabDetailRead(owner, key)!
    const newer = admitGitLabDetailRead(owner, key)!
    expect(isLatestGitLabDetailRead(owner, older)).toBe(false)
    expect(isLatestGitLabDetailRead(owner, newer)).toBe(true)
    expect(releaseGitLabDetailReadLoading(owner, newer)).toBe(true)
    expect(isLatestGitLabDetailRead(owner, older)).toBe(false)
    expect(releaseGitLabDetailReadLoading(owner, older)).toBe(false)
  })

  it('gives loading to the newest admission only, and releases it once', () => {
    const { owner, key } = committed()
    const older = admitGitLabDetailRead(owner, key)!
    const newer = admitGitLabDetailRead(owner, key)!
    expect(releaseGitLabDetailReadLoading(owner, older)).toBe(false)
    expect(releaseGitLabDetailReadLoading(owner, newer)).toBe(true)
    expect(releaseGitLabDetailReadLoading(owner, newer)).toBe(false)
  })

  it('admits nothing routed from a model the committed owner replaced', () => {
    const { owner } = committed()
    const stale = buildGitLabDetailReadOwnerKey({ ...base, branch: 'other' })
    expect(admitGitLabDetailRead(owner, stale)).toBeNull()
    expect(owner.pending).toBeNull()
  })

  it('fences an epoch across A -> B -> A even when the same owner key returns', () => {
    const { owner, key } = committed()
    const ticket = admitGitLabDetailRead(owner, key)!
    retireGitLabDetailReadOwner(owner)
    const other = buildGitLabDetailReadOwnerKey({ ...base, worktreeId: 'wt-b' })
    expect(commitGitLabDetailReadOwner(owner, other)).toEqual({
      ownerChanged: true,
      clearLoading: true
    })
    retireGitLabDetailReadOwner(owner)
    expect(commitGitLabDetailReadOwner(owner, key)).toEqual({
      ownerChanged: true,
      clearLoading: false
    })
    expect(isLatestGitLabDetailRead(owner, ticket)).toBe(false)
    expect(releaseGitLabDetailReadLoading(owner, ticket)).toBe(false)
  })

  it('writes nothing while retired, and resumes the epoch when setup reruns for the same key', () => {
    const { owner, key } = committed()
    const ticket = admitGitLabDetailRead(owner, key)!
    retireGitLabDetailReadOwner(owner)
    expect(isLatestGitLabDetailRead(owner, ticket)).toBe(false)
    expect(admitGitLabDetailRead(owner, key)).toBeNull()
    // A Strict Mode effect replay: same mounted panel, same committed owner.
    expect(commitGitLabDetailReadOwner(owner, key)).toEqual({
      ownerChanged: false,
      clearLoading: false
    })
    expect(isLatestGitLabDetailRead(owner, ticket)).toBe(true)
    expect(releaseGitLabDetailReadLoading(owner, ticket)).toBe(true)
  })

  it('reports an owner change and nothing to clear when no read was pending', () => {
    const { owner } = committed()
    retireGitLabDetailReadOwner(owner)
    expect(
      commitGitLabDetailReadOwner(owner, buildGitLabDetailReadOwnerKey({ ...base, review: null }))
    ).toEqual({ ownerChanged: true, clearLoading: false })
  })

  it('admits nothing after disposal', () => {
    const { owner, key } = committed()
    retireGitLabDetailReadOwner(owner)
    expect(admitGitLabDetailRead(owner, key)).toBeNull()
  })
})

describe('push-target-only transitions', () => {
  const contextKey = (pushTarget: { branchName: string } | null, branch = 'feature'): string =>
    buildChecksPanelGitStatusContextKey({
      repoId: 'repo-1',
      worktreeId: 'wt-a',
      worktreePath: '/fixture/wt-a',
      branch,
      runtimeEnvironmentId: null,
      repoConnectionId: null,
      localExecutionScope: 'host',
      pushTarget: pushTarget ? { remoteName: 'origin', branchName: pushTarget.branchName } : null
    })

  it('recognizes a change of push target alone', () => {
    expect(
      isChecksPanelPushTargetOnlyContextChange(contextKey(null), contextKey({ branchName: 'x' }))
    ).toBe(true)
    expect(
      isChecksPanelPushTargetOnlyContextChange(
        contextKey(null),
        contextKey({ branchName: 'x' }, 'other')
      )
    ).toBe(false)
    expect(isChecksPanelPushTargetOnlyContextChange(contextKey(null), contextKey(null))).toBe(false)
  })

  const keeps = (
    overrides: Partial<Parameters<typeof keepsGitLabDetailStateOnPushTargetOnlyChange>[0]>
  ): boolean =>
    keepsGitLabDetailStateOnPushTargetOnlyChange({
      previousOwnerKey: 'owner-a',
      ownerKey: 'owner-a',
      gitLabSelected: true,
      noReviewSelected: false,
      loadingOwnerKey: null,
      ...overrides
    })

  it('keeps GitLab state only for the same GitLab owner', () => {
    expect(keeps({})).toBe(true)
    expect(keeps({ ownerKey: 'owner-b' })).toBe(false)
    // GitHub keeps its own baseline reset.
    expect(keeps({ gitLabSelected: false })).toBe(false)
  })

  it('keeps a pre-selection owner only while its own GitLab detail read holds loading', () => {
    const preSelection = { gitLabSelected: false, noReviewSelected: true }
    // Loading claimed by anything else (a GitHub Refresh with a suppressed PR) is not a GitLab read.
    expect(keeps(preSelection)).toBe(false)
    expect(keeps({ ...preSelection, loadingOwnerKey: 'owner-a' })).toBe(true)
    expect(keeps({ ...preSelection, loadingOwnerKey: 'owner-old' })).toBe(false)
    expect(keeps({ ...preSelection, loadingOwnerKey: 'owner-a', ownerKey: 'owner-b' })).toBe(false)
    expect(
      keeps({ gitLabSelected: false, noReviewSelected: false, loadingOwnerKey: 'owner-a' })
    ).toBe(false)
  })
})
