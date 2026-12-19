import { useMemo } from 'react'
import type { CodexAccountSelectionTarget } from '../../../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { ClaudeHostFolders } from '../../../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  collectClaudeAccountWorkers,
  type ClaudeAccountWorkers
} from '@/lib/agent-session/accounts/claude/claude-account-workers'
import { useAppStoreFields } from '@/store/use-app-store-keys'

export function useClaudeAccountWorkers(
  owner: RuntimeClientTarget,
  target: CodexAccountSelectionTarget,
  host: ClaudeHostFolders
): ReadonlyMap<string | null, ClaudeAccountWorkers> {
  // Why: a serialized answer keeps the pane from re-rendering on every agent status update.
  const serialized = useAppStoreFields(
    [
      'activeRepoId',
      'activeWorkspaceExecutionHostId',
      'activeWorktreeId',
      'agentStatusByPaneKey',
      'folderWorkspaces',
      'paneForegroundAgentByPaneKey',
      'projects',
      'ptyIdsByTabId',
      'repos',
      'runtimeEnvironments',
      'settings',
      'sleepingAgentSessionsByPaneKey',
      'tabsByWorktree',
      'terminalLayoutsByTabId',
      'worktreesByRepo'
    ],
    (fields) => JSON.stringify([...collectClaudeAccountWorkers(fields, owner, target, host)])
  )
  return useMemo(() => {
    const entries: [string | null, ClaudeAccountWorkers][] = JSON.parse(serialized)
    return new Map(entries)
  }, [serialized])
}
