import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import {
  buildHostSessionRouting,
  type HostPersistenceState
} from './workspace-session-host-persistence'

describe.skipIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'switch-off parity: buildHostSessionRouting stays unmemoized',
  () => {
    it('rebuilds routing fresh on each call instead of serving a module-level memo', () => {
      expect(ORCA_LAYOUT_OWNER_IS_MAIN).toBe(false)
      const repo: {
        id: string
        connectionId?: string | null
        executionHostId?: ExecutionHostId | null
      } = {
        id: 'repo-1',
        connectionId: null,
        executionHostId: 'local'
      }
      const state: HostPersistenceState = {
        repos: [repo],
        worktreesByRepo: {}
      }

      const first = buildHostSessionRouting(state)
      expect(first.hostIdByWorktreeId('repo-1::/tmp/w1')).toBe('local')

      // Mutate the repo object in place while keeping the state field identities unchanged.
      repo.executionHostId = 'ssh:box-1'

      const second = buildHostSessionRouting(state)
      expect(second).not.toBe(first)
      expect(second.hostIdByWorktreeId('repo-1::/tmp/w1')).toBe('ssh:box-1')
    })
  }
)
