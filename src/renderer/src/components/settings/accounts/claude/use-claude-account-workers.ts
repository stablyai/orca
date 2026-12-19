import { useMemo } from 'react'
import type { CodexAccountSelectionTarget } from '../../../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { ClaudeHostFolders } from '../../../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  collectClaudeAccountWorkers,
  type ClaudeAccountWorkers
} from '@/lib/agent-session/accounts/claude/claude-account-workers'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'

export function useClaudeAccountWorkers(
  owner: RuntimeClientTarget,
  target: CodexAccountSelectionTarget,
  host: ClaudeHostFolders
): ReadonlyMap<string | null, ClaudeAccountWorkers> {
  const panes = useAppStoreFields(
    [
      'settings',
      'tabsByWorktree',
      'ptyIdsByTabId',
      'terminalLayoutsByTabId',
      'agentStatusByPaneKey',
      'sleepingAgentSessionsByPaneKey',
      'paneForegroundAgentByPaneKey'
    ],
    (fields) => fields
  )
  return useMemo(
    () => collectClaudeAccountWorkers(useAppStore.getState(), owner, target, host),
    // Why: `panes` changes identity when any field the inventory reads does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [panes, owner, target, host]
  )
}
