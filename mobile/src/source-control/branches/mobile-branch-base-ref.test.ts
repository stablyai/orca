import { expect, it } from 'vitest'
import { resolveMobileBaseRefs } from './mobile-branch-base-ref'

const PINNED = 'c'.repeat(40)

// A wrong answer here rebases the branch onto another repository's branch of the same name.
it.each([
  ['the PR lives on origin', null, null, 'origin/main', 'origin', 'origin/release'],
  ['origin is a fork of its repository', null, null, 'origin/main', 'upstream', 'origin/main'],
  ['the saved base is a fork', null, 'myfork/main', 'origin/main', 'origin', 'myfork/main'],
  [
    'the saved base follows it',
    null,
    'upstream/main',
    'origin/main',
    'upstream',
    'upstream/release'
  ],
  [
    'the saved base is a full ref',
    null,
    'refs/remotes/origin/main',
    null,
    'origin',
    'refs/remotes/origin/release'
  ],
  ['a remote only starts alike', null, 'origin2/main', 'origin/main', 'origin', 'origin2/main'],
  ['the default is a local branch', null, null, 'main', 'origin', 'main'],
  ['a pinned commit, on a fork', PINNED, null, 'origin/main', 'upstream', PINNED],
  ['GitLab names no remote', null, null, 'origin/main', undefined, 'origin/release']
])(
  'takes a review base only from its own remote: %s',
  (_case, worktreeBaseRef, repoBaseRef, defaultBaseRef, baseRemote, expected) => {
    const bases = resolveMobileBaseRefs(
      { worktreeBaseRef, repoBaseRef, complete: true },
      {
        compareAgainstUpstream: false,
        review: { state: 'open', baseRefName: 'release', baseRemote }
      },
      defaultBaseRef
    )
    expect(bases.effectiveBaseRef).toBe(expected)
    expect(bases.compareBaseRef).toBe(expected)
  }
)
