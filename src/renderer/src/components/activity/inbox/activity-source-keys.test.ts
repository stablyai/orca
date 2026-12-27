import { describe, expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import { activitySourceKeys } from './activity-source-keys'

// Hidden sources are saved by these keys, so their text must not change between releases.
describe('activitySourceKeys', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the folder and repo paths read only `repos`.
  const state = { repos: [{ id: 'r1' }] } as unknown as AppState

  it('keys a worktree under its repo, and a folder workspace as its own project', () => {
    expect(activitySourceKeys(state, [], { worktreeId: 'r1::/work/feature' })).toMatchObject({
      project: 'repo:r1',
      session: 'workspace:r1::/work/feature'
    })
    expect(activitySourceKeys(state, [], { worktreeId: 'folder:f1' })).toMatchObject({
      project: 'folder:f1',
      session: null
    })
  })
})
