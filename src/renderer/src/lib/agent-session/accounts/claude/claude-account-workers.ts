/** Which workspaces run a Claude terminal on each account; null is System default. */
import {
  isClaudePaneOnAccount,
  resolveClaudePaneFolder
} from '../../../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import type { ClaudeHostFolders } from '../../../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import {
  normalizeCodexAccountSelectionTarget,
  type CodexAccountSelectionTarget
} from '../../../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { selectOrchestrationWorkerWorkspaceLabel } from '@/lib/orchestration-worker-workspace-label'
import { localClaudePanes, type ClaudePaneInventoryState } from './claude-pane-inventory'

type ClaudeAccountWorkersState = ClaudePaneInventoryState &
  Parameters<typeof selectOrchestrationWorkerWorkspaceLabel>[0]

export type ClaudeAccountWorkers = { sessions: number; workspaces: string[] }

export function collectClaudeAccountWorkers(
  state: ClaudeAccountWorkersState,
  owner: RuntimeClientTarget,
  target: CodexAccountSelectionTarget,
  host: ClaudeHostFolders
): Map<string | null, ClaudeAccountWorkers> {
  const saved = state.settings?.claudeManagedAccounts ?? []
  const hostFolders =
    normalizeCodexAccountSelectionTarget(target).runtime === 'host' ? host : undefined
  const accountIds = [null, ...saved.map((account) => account.id)]
  const result = new Map<string | null, ClaudeAccountWorkers>()
  for (const pane of localClaudePanes(state, owner, target)) {
    const paneKey = makePaneKey(pane.tabId, pane.leafId)
    // Why: a saved session outlives its Claude process; a pane back at the shell is not a worker.
    if (!pane.inLane || state.paneForegroundAgentByPaneKey[paneKey]?.shellForeground) {
      continue
    }
    const folder = resolveClaudePaneFolder(
      pane.transcriptPath,
      saved,
      hostFolders,
      getRendererAppPlatform()
    )
    const accountId = accountIds.find((id) => isClaudePaneOnAccount(folder, id, hostFolders))
    if (accountId === undefined) {
      continue
    }
    const workers = result.get(accountId) ?? { sessions: 0, workspaces: [] }
    workers.sessions += 1
    const name = selectOrchestrationWorkerWorkspaceLabel(state, pane.worktreeId)
    if (name && !workers.workspaces.includes(name)) {
      workers.workspaces.push(name)
    }
    result.set(accountId, workers)
  }
  return result
}
