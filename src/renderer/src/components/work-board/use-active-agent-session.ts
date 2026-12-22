import { useAppStoreEntry } from '@/store/use-app-store-keys'

export type ActiveAgentSession = { sessionId: string; title: string }

/** The chat session in the focused tab of a workspace, if that tab is one. */
export function useActiveAgentSession(workspace: string | null): ActiveAgentSession | null {
  const group = useAppStoreEntry('activeGroupIdByWorktree', workspace)
  const tabId = useAppStoreEntry(
    'groupsByWorktree',
    workspace,
    (groups) => (group ? groups?.find((g) => g.id === group) : groups?.[0])?.activeTabId
  )
  const sessionId = useAppStoreEntry(
    'unifiedTabsByWorktree',
    workspace,
    (tabs) => tabs?.find((t) => t.id === tabId && t.contentType === 'agent-session')?.entityId
  )
  const title = useAppStoreEntry('unifiedTabsByWorktree', workspace, (tabs) => {
    const tab = tabs?.find((t) => t.id === tabId && t.contentType === 'agent-session')
    return tab ? tab.customLabel || tab.aiVaultTitle?.title || tab.generatedLabel || tab.label : ''
  })
  return sessionId ? { sessionId, title: title ?? '' } : null
}
