import { appStoreActions } from '@/store/actions'
import { normalizeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  isAiVaultAgent,
  type AiVaultAgent
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultPanelWorkspace } from '../scope/ai-vault-panel-workspace'

export type AgentSessionHistoryModalRequest = {
  workspace: AiVaultPanelWorkspace
  /** The chat `/resume` was typed in, which a picked conversation replaces. */
  chatTabId: string
  initialQuery: string
  /** The chat's agent, which the panel's agent filter starts on. */
  agent?: AiVaultAgent
  /** A room's `/resume`: a pick opens in its own tab instead of replacing the room. */
  alongside?: true
}

type AgentSessionHistoryBrowseRequest = { mode: 'browse'; initialQuery: string }

// Keep renderer elements outside modal data, tied to the lifetime of this opening.
const browseReturnFocus = new WeakMap<object, HTMLElement | null>()

export function getAgentSessionHistoryBrowseReturnFocus(
  data: object
): HTMLElement | null | undefined {
  return browseReturnFocus.get(data)
}

/** Cmd+J opens history to browse, without a chat to replace. */
export function openAgentSessionHistorySearch(
  query: string,
  previousFocus: HTMLElement | null
): void {
  const initialQuery = query.trim()
  if (initialQuery) {
    const data = { mode: 'browse', initialQuery }
    browseReturnFocus.set(data, previousFocus)
    appStoreActions.openModal('agent-session-history', data)
  }
}

export function openAgentSessionHistoryModal(request: AgentSessionHistoryModalRequest): void {
  appStoreActions.openModal('agent-session-history', {
    worktreeId: request.workspace.worktreeId,
    executionHostId: request.workspace.executionHostId,
    chatTabId: request.chatTabId,
    initialQuery: request.initialQuery,
    agent: request.agent,
    alongside: request.alongside
  })
}

export function readAgentSessionHistoryModalRequest(
  data: Record<string, unknown>
): AgentSessionHistoryModalRequest | AgentSessionHistoryBrowseRequest | null {
  if (data.mode === 'browse') {
    const initialQuery = typeof data.initialQuery === 'string' ? data.initialQuery.trim() : ''
    return initialQuery ? { mode: 'browse', initialQuery } : null
  }
  if (typeof data.worktreeId !== 'string' || typeof data.chatTabId !== 'string') {
    return null
  }
  const executionHostId =
    typeof data.executionHostId === 'string' ? normalizeExecutionHostId(data.executionHostId) : null
  return {
    workspace: {
      worktreeId: data.worktreeId,
      ...(executionHostId ? { executionHostId } : {})
    },
    chatTabId: data.chatTabId,
    initialQuery: typeof data.initialQuery === 'string' ? data.initialQuery : '',
    ...(isAiVaultAgent(data.agent) ? { agent: data.agent } : {}),
    ...(data.alongside === true ? { alongside: true } : {})
  }
}
