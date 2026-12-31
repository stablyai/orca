import { createContext, useContext } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useLocalSearchParams } from 'expo-router'
import { structuredSessionIdFromNotificationPane } from '#shared/agent-session/view/structured-session-notification-pane'
import { cachedHostCatalog } from '../host-screen/catalog/host-list-queries'
import { firstParam } from '../navigation/route-param-reader'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { useShellStorage } from '../platform/shell-storage/shell-storage'
import {
  DEFAULT_SESSION_VIEW_KEY,
  NEW_AGENT_SURFACE_KEY,
  parseSessionViewOverrides,
  sessionViewOverridesKey
} from '../storage/session-view-preferences'
import { resolveMobileNativeChat } from './native-chat/conversation/mobile-native-chat-eligibility'
import { sessionTabsKey } from './tabs/mobile-session-last-tabs'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import { storedSessionTabForPane } from './tabs/notification-pane-tab'

/** The pane the session was opened on, kept here because the route drops it once it is read. */
export const SessionOpeningPaneContext = createContext('')

/** The tab the session is about to open on, by the strip the phone kept; null when it kept none that says. */
export function useStoredOpeningTab(): MobileSessionTab | null {
  const params = useLocalSearchParams<Record<string, string | string[]>>()
  const queryClient = useQueryClient()
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const paneKey = useContext(SessionOpeningPaneContext)
  const tabs = queryClient.getQueryData<MobileSessionTab[]>(
    sessionTabsKey(firstParam(params.hostId), exec, firstParam(params.worktreeId))
  )
  return tabs ? storedSessionTabForPane(tabs, paneKey) : null
}

/** Whether the session is about to open on a chat, from what the phone knows before the computer answers. */
export function useSessionOpensOnChat(): boolean {
  const params = useLocalSearchParams<Record<string, string | string[]>>()
  const hostId = firstParam(params.hostId)
  const worktreeId = firstParam(params.worktreeId)
  const queryClient = useQueryClient()
  const storage = useShellStorage()
  const paneKey = useContext(SessionOpeningPaneContext)
  const tab = useStoredOpeningTab()
  if (structuredSessionIdFromNotificationPane(paneKey) !== null) {
    return true
  }
  const cliOpensAsChat = storage?.[DEFAULT_SESSION_VIEW_KEY] === 'chat'
  if (tab !== null) {
    const picked = parseSessionViewOverrides(
      storage?.[sessionViewOverridesKey(hostId, worktreeId)]
    ).get(tab.id)
    return (
      tab.type === 'agent-session' ||
      ((picked ? picked === 'chat' : cliOpensAsChat) && resolveMobileNativeChat(tab, true) !== null)
    )
  }
  const row = cachedHostCatalog(queryClient, hostId)?.worktrees.find(
    (w) => w.worktreeId === worktreeId
  )
  if (row) {
    const agents = row.agents ?? []
    return cliOpensAsChat
      ? agents.length > 0
      : agents.some((agent) => structuredSessionIdFromNotificationPane(agent.paneKey) !== null)
  }
  // As loadPhoneAgentSurface: a default view of Chat wins, and an unset pick follows one of Terminal.
  return (
    cliOpensAsChat ||
    (storage?.[NEW_AGENT_SURFACE_KEY] ?? storage?.[DEFAULT_SESSION_VIEW_KEY]) !== 'terminal'
  )
}
