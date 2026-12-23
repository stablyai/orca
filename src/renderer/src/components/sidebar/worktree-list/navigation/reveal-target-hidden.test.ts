// A reveal waits for its row unless every workspace it could mean is hidden.
import { describe, expect, it } from 'vitest'
import {
  NO_HIDDEN_PROJECTS,
  type HiddenProjects
} from '../../../../../../shared/project/catalog/hidden-projects'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { isRevealTargetHidden } from './reveal-target-hidden'

const id = 'repo::/work/shared'
const hiddenHere = makeWorktree({ id, repoId: 'repo', hostId: 'local', hiddenAt: 1700 })
const listedThere = makeWorktree({ id, repoId: 'repo', hostId: 'ssh:box' })
const hiddenThere = makeWorktree({ id, repoId: 'repo', hostId: 'ssh:box', hiddenAt: 1800 })

const projectHiddenOn = (hostId: string): HiddenProjects => ({
  any: true,
  isRowHidden: (row) => row.hostId === hostId,
  isProjectHidden: () => false
})

describe('isRevealTargetHidden', () => {
  it('keeps waiting when a request without a host also matches a listed copy', () => {
    expect(
      isRevealTargetHidden([hiddenHere, listedThere], NO_HIDDEN_PROJECTS, { worktreeId: id })
    ).toBe(false)
  })

  it('gives up when every copy the request matches is hidden', () => {
    expect(
      isRevealTargetHidden([hiddenHere, hiddenThere], NO_HIDDEN_PROJECTS, { worktreeId: id })
    ).toBe(true)
  })

  it('looks only at the named host when the request names one', () => {
    const worktrees = [hiddenHere, listedThere]
    expect(
      isRevealTargetHidden(worktrees, NO_HIDDEN_PROJECTS, {
        worktreeId: id,
        executionHostId: 'local'
      })
    ).toBe(true)
    expect(
      isRevealTargetHidden(worktrees, NO_HIDDEN_PROJECTS, {
        worktreeId: id,
        executionHostId: 'ssh:box'
      })
    ).toBe(false)
  })

  it('counts a copy in a hidden project as hidden', () => {
    const listedHere = makeWorktree({ id, repoId: 'repo', hostId: 'local' })
    expect(
      isRevealTargetHidden([listedHere, hiddenThere], projectHiddenOn('local'), { worktreeId: id })
    ).toBe(true)
    expect(
      isRevealTargetHidden([listedHere, listedThere], projectHiddenOn('local'), { worktreeId: id })
    ).toBe(false)
  })

  it('is not hidden when no workspace has the id', () => {
    expect(isRevealTargetHidden([], NO_HIDDEN_PROJECTS, { worktreeId: id })).toBe(false)
  })
})
