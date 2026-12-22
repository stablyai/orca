import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

export type SessionTabProps = {
  tabId: string
  color?: string | null
  isPinned?: boolean
  viewMode?: 'terminal' | 'chat'
  customTitle?: string | null
  /** The user typed customTitle; absent, a client applied it. */
  userRename?: true
}

export async function renameStructuredSessionConversation(
  sessionId: string,
  customTitle: string | null,
  installHost: () => Promise<void>
): Promise<void> {
  await installHost()
  const result = await getStructuredAgentSessionHost()?.setUserConversationName(
    sessionId,
    customTitle ?? '',
    'rename'
  )
  if (!result?.applied) {
    throw new Error('agent_session_rename_failed')
  }
}

export async function renameStructuredSessionTab<Props extends { customTitle?: string | null }>(
  snapshot: RuntimeMobileSessionTabsSnapshot | undefined,
  tabId: string,
  props: Props,
  installHost: () => Promise<void>
): Promise<Props> {
  const tab = snapshot?.tabs.find(
    (candidate) => candidate.id === tabId && candidate.type === 'agent-session'
  )
  if (props.customTitle === undefined || tab?.type !== 'agent-session') {
    return props
  }
  await renameStructuredSessionConversation(tab.sessionId, props.customTitle, installHost)
  return { ...props, customTitle: undefined }
}
