import { useCallback, useMemo } from 'react'
import { isAiVaultAgent } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { Translate } from '@/i18n/use-translate'
import { getSavedTerminalSessionName } from '@/lib/agent-session/history/session-names/terminal-session-names'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { activateTerminalTabOnOwner } from '@/lib/workspace/tabs/terminal-tab-owner-activation'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { chatPaneKey } from '../../../../shared/agent-session/view/chat-pane-address'
import { isStructuredTab } from '../../../../shared/agent-session/view/structured-agent-session-tab'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { tabHasLivePty } from '../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import type { QuiboSessionTab } from './QuiboAgentsView'
import {
  findStandingSessions,
  STANDING_ROLES,
  standingKey,
  type QuiboNamedTab,
  type QuiboStandingRole,
  type QuiboStandingSession
} from './quibo-standing-sessions'

export function standingRoleName(t: Translate, role: QuiboStandingRole): string {
  return {
    lead: t('quibo.shell.agents.roleLead', 'Lead'),
    architect: t('quibo.shell.agents.roleArchitect', 'Architect'),
    security: t('quibo.shell.agents.roleSecurity', 'Security')
  }[role]
}

/**
 * A chat keeps no terminal name of its own: "Continue in chat" closes the terminal it came from.
 * The name that terminal had is saved per conversation, so the chat is known by it.
 */
export function standingChatName(
  tab: Tab,
  providerSessionId: string | null | undefined
): string | null {
  if (tab.customLabel?.trim()) {
    return tab.customLabel
  }
  return providerSessionId
    ? getSavedTerminalSessionName(
        tab.executionHostId ?? LOCAL_EXECUTION_HOST_ID,
        isAiVaultAgent(tab.agentSessionAgent) ? tab.agentSessionAgent : 'claude',
        providerSessionId
      )
    : null
}

/** The selected organisation's standing agents, in its terminals or chats, and how to open one. */
export function useQuiboStandingSessions(
  orgName: string | null,
  sessionTabs: readonly QuiboSessionTab[],
  openSession: (worktreeId: string) => void
): {
  standing: readonly QuiboStandingSession[]
  openStanding: (agent: QuiboStandingSession) => void
} {
  // Ids only, so that a terminal title that changes does not count as another list.
  const found = useAppStoreFields(
    ['tabsByWorktree', 'ptyIdsByTabId', 'unifiedTabsByWorktree', 'agentStatusByPaneKey'],
    useShallow((s): Readonly<Record<string, string>> =>
      Object.fromEntries(
        findStandingSessions(orgName, sessionTabs, (id) => {
          const terminals: QuiboNamedTab[] = (s.tabsByWorktree[id] ?? []).map((tab) => ({
            id: tab.id,
            name: tab.customTitle,
            live: tabHasLivePty(s.ptyIdsByTabId, tab.id),
            createdAt: tab.createdAt
          }))
          const chats: QuiboNamedTab[] = (s.unifiedTabsByWorktree[id] ?? [])
            .filter(isStructuredTab)
            .map((tab) => ({
              id: tab.id,
              name: standingChatName(
                tab,
                s.agentStatusByPaneKey.get(chatPaneKey(tab.entityId))?.providerSession?.id
              ),
              live: true,
              createdAt: tab.createdAt,
              chat: true
            }))
          return [...terminals, ...chats]
        }).map(({ key, tabId, chat }) => [key, chat ? `chat:${tabId}` : tabId])
      )
    )
  )
  const standing = useMemo(
    () =>
      STANDING_ROLES.flatMap((role) =>
        sessionTabs.flatMap((session) => {
          const key = standingKey(session.id, role)
          const value = found[key]
          if (!value) {
            return []
          }
          const chat = value.startsWith('chat:')
          return [
            {
              key,
              role,
              tabId: chat ? value.slice('chat:'.length) : value,
              chat,
              session
            }
          ]
        })
      ),
    [found, sessionTabs]
  )
  const openStanding = useCallback(
    ({ session, tabId, chat }: QuiboStandingSession) => {
      openSession(session.id)
      if (chat) {
        activateStructuredAgentSessionTab({ worktreeId: session.id, tabId })
        return
      }
      activateTabAndFocusPane(tabId, null)
      activateTerminalTabOnOwner(session.id, tabId, null)
    },
    [openSession]
  )
  return { standing, openStanding }
}
