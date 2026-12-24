import { useMemo } from 'react'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { agentRowFields } from './worktree-agent-host-ownership'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { createWorktreeAgentHostKeysSelector } from './worktree-agent-rows-projection'

/** Roots a host-scoped card shows; the same keys while no same-ID twin's rows are mixed in. */
export function useHostRootKeys(
  worktreeId: string,
  executionHostId: ExecutionHostId | undefined,
  roots: readonly string[]
): readonly string[] {
  const select = useMemo(
    () =>
      executionHostId ? createWorktreeAgentHostKeysSelector(worktreeId, executionHostId) : null,
    [worktreeId, executionHostId]
  )
  return useAppStoreFieldsWhen(
    select !== null && roots.length > 0,
    agentRowFields,
    (s) => (select ? select(s, roots) : roots),
    roots
  )
}
