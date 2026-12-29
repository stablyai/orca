import { useAppStore } from '@/store'
import type { CloseTerminalDialogCopyKind } from '@/store/slices/tabs/closing/running-terminal-close-confirm'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'

/** Share agent classification across pane- and PTY-scoped close prompts so identical closes use identical copy. */
export function resolveLeafCloseCopyKind(
  tabId: string,
  leafId: string | null | undefined
): CloseTerminalDialogCopyKind {
  return resolveLeafAgentType(tabId, leafId) ? 'agent' : 'command'
}

function resolveLeafAgentType(tabId: string, leafId: string | null | undefined): AgentType | null {
  // Legacy/mid-attach leaf IDs may fail makePaneKey; confirmation must not break close.
  if (!leafId || !isTerminalLeafId(leafId) || !tabId || tabId.includes(':')) {
    return null
  }
  const agentStatusByPaneKey = useAppStore.getState().agentStatusByPaneKey
  const agentType = agentStatusByPaneKey.get(makePaneKey(tabId, leafId))?.agentType
  return agentType && agentType !== 'unknown' ? agentType : null
}

/** Agent copy wins mixed splits because stopping an agent mid-task is the costlier surprise; only a lone busy agent is named. */
export function resolveBusyPtyCloseSubject(
  tabId: string,
  busyPtyIds: readonly string[]
): { copyKind: CloseTerminalDialogCopyKind; agent?: AgentType } {
  const ptyIdsByLeafId =
    useAppStore.getState().terminalLayoutsByTabId?.[tabId]?.ptyIdsByLeafId ?? {}
  const agents = new Set<AgentType>()
  for (const [leafId, ptyId] of Object.entries(ptyIdsByLeafId)) {
    const agent = busyPtyIds.includes(ptyId) ? resolveLeafAgentType(tabId, leafId) : null
    if (agent) {
      agents.add(agent)
    }
  }
  if (agents.size === 0) {
    return { copyKind: 'command' }
  }
  return agents.size === 1 ? { copyKind: 'agent', agent: [...agents][0] } : { copyKind: 'agent' }
}
