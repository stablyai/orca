import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { AppState } from '@/store/types'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { sleepingAgentRecordIndex } from '@/store/terminals/sleep/sleeping-agent-record-index'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentSessionRecord
} from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AiVaultResumeCommandSession } from '../../../../../shared/ai-vault/resume/ai-vault-resume-startup'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export type WorkspaceForkSession = {
  key: string
  paneKey: string
  label: string | undefined
  session: AiVaultResumeCommandSession & { agent: 'claude' | 'codex' }
}

export function workspaceForkSessions(
  state: AppState,
  worktreeId: string,
  hostId: ExecutionHostId,
  selectedPaneKey?: string,
  rows = {
    live: workspaceLiveForkRows(state.agentStatusByPaneKey, worktreeId),
    sleeping: workspaceSleepingForkRows(state.sleepingAgentSessionsByPaneKey, worktreeId)
  }
): WorkspaceForkSession[] {
  const sessions = new Map<string, WorkspaceForkSession>()
  const observedPanes = new Set<string>()
  const add = (
    paneKey: string,
    agent: string | undefined,
    provider: AgentProviderSessionMetadata | undefined,
    label: string | undefined,
    codexHome?: string
  ): void => {
    if (
      (selectedPaneKey && paneKey !== selectedPaneKey) ||
      (agent !== 'claude' && agent !== 'codex') ||
      provider?.key !== 'session_id' ||
      !provider.id.trim()
    ) {
      return
    }
    const key = JSON.stringify([agent, provider.id])
    if (!sessions.has(key)) {
      sessions.set(key, {
        key,
        paneKey,
        label,
        session: {
          agent,
          sessionId: provider.id,
          cwd: null,
          codexHome: agent === 'codex' ? codexHome?.trim() || null : null,
          executionHostId: hostId,
          filePath: provider.transcriptPath
        }
      })
    }
  }
  const tabs = state.tabsByWorktree[worktreeId] ?? []
  const singleOwner = getKnownExecutionHostIdForWorktree(state, worktreeId)
  // If a tab ID names another host's twin, it cannot prove the pane belongs here.
  const ownsPane = (paneKey: string, tabId = parsePaneKey(paneKey)?.tabId): boolean =>
    state.agentConversationsByPaneKey[paneKey]?.executionHostId === hostId ||
    (!state.agentConversationsByPaneKey[paneKey] &&
      singleOwner === hostId &&
      tabs.some((tab) => tab.id === tabId))
  for (const entry of rows.live) {
    if (entry.worktreeId !== worktreeId || !ownsPane(entry.paneKey, entry.tabId)) {
      continue
    }
    observedPanes.add(entry.paneKey)
    if (
      !entry.restoredUnconfirmed &&
      entry.executionHost !== 'shared' &&
      entry.terminalResumeEligible !== false
    ) {
      add(
        entry.paneKey,
        entry.agentType,
        entry.providerSession,
        entry.terminalTitle,
        entry.agentType === 'codex'
          ? state.getAgentLaunchConfigForStatusEntry(entry)?.agentEnv.CODEX_HOME
          : undefined
      )
    }
  }
  for (const record of rows.sleeping) {
    if (
      record.worktreeId === worktreeId &&
      !observedPanes.has(record.paneKey) &&
      ownsPane(record.paneKey, record.tabId)
    ) {
      add(
        record.paneKey,
        record.agent,
        record.providerSession,
        record.terminalTitle,
        record.launchConfig?.agentEnv.CODEX_HOME
      )
    }
  }
  return [...sessions.values()]
}

export function workspaceLiveForkRows(
  statuses: AppState['agentStatusByPaneKey'],
  worktreeId: string
): AgentStatusEntry[] {
  return statuses.projection.entries(worktreeId, statuses)
}

export function workspaceSleepingForkRows(
  records: AppState['sleepingAgentSessionsByPaneKey'],
  worktreeId: string
): SleepingAgentSessionRecord[] {
  return sleepingAgentRecordIndex.entries(records, worktreeId).map(([, record]) => record)
}
