import { useShallow } from '@/store/shallow'
import { useAgentStatusSelector } from '@/runtime/agent-status/use-agent-status'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { findTabAgentEntry } from './native-chat-tab-agent-entry'

function chatIdentity(entry: AgentStatusEntry | undefined) {
  if (!entry) {
    return undefined
  }
  return {
    paneKey: entry.paneKey,
    agentType: entry.agentType,
    sessionId: entry.providerSession?.id ?? null,
    transcriptPath: entry.providerSession?.transcriptPath ?? null
  }
}

export function useNativeChatStatusEntry(
  terminalTabId: string,
  preferredPaneKey: string | undefined
) {
  const pane = useAgentStatusSelector(preferredPaneKey, useShallow(chatIdentity))
  const fallback = useAppStoreKeyWhen(
    !preferredPaneKey,
    'agentStatusByPaneKey',
    useShallow((statuses) => chatIdentity(findTabAgentEntry(statuses, terminalTabId))),
    undefined
  )
  const entry = preferredPaneKey ? pane : fallback
  return {
    entry,
    paneKey: preferredPaneKey ?? entry?.paneKey ?? `${terminalTabId}:`
  }
}
