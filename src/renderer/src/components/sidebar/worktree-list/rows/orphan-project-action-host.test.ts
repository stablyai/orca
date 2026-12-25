import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { orphanProjectActionHostId } from './orphan-project-action-host'

describe('orphanProjectActionHostId', () => {
  it('only authorizes a section whose rows belong to one host', () => {
    expect(
      orphanProjectActionHostId(
        new Map<ExecutionHostId, readonly string[]>([['local', ['worktree-1']]])
      )
    ).toBe('local')
    expect(
      orphanProjectActionHostId(
        new Map<ExecutionHostId, readonly string[]>([
          ['local', ['worktree-1']],
          ['runtime:remote', ['worktree-2']]
        ])
      )
    ).toBeUndefined()
    expect(orphanProjectActionHostId(undefined)).toBeUndefined()
  })
})
