import { useCallback, useMemo } from 'react'
import type { Translate } from '@/i18n/use-translate'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { activateTerminalTabOnOwner } from '@/lib/workspace/tabs/terminal-tab-owner-activation'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { tabHasLivePty } from '../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import type { QuiboSessionTab } from './QuiboAgentsView'
import {
  findStandingSessions,
  STANDING_ROLES,
  standingKey,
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

/** The selected organisation's standing agents that run in its terminals, and how to open one. */
export function useQuiboStandingSessions(
  orgName: string | null,
  sessionTabs: readonly QuiboSessionTab[],
  openSession: (worktreeId: string) => void
): {
  standing: readonly QuiboStandingSession[]
  openStanding: (agent: QuiboStandingSession) => void
} {
  // Ids only, so that a terminal title that changes does not count as another list.
  const tabIds = useAppStoreFields(
    ['tabsByWorktree', 'ptyIdsByTabId'],
    useShallow((s): Readonly<Record<string, string>> =>
      Object.fromEntries(
        findStandingSessions(orgName, sessionTabs, (id) =>
          (s.tabsByWorktree[id] ?? []).map((tab) => ({
            id: tab.id,
            name: tab.customTitle,
            live: tabHasLivePty(s.ptyIdsByTabId, tab.id),
            createdAt: tab.createdAt
          }))
        ).map(({ key, tabId }) => [key, tabId])
      )
    )
  )
  const standing = useMemo(
    () =>
      STANDING_ROLES.flatMap((role) =>
        sessionTabs.flatMap((session) => {
          const key = standingKey(session.id, role)
          return tabIds[key] ? [{ key, role, tabId: tabIds[key], session }] : []
        })
      ),
    [tabIds, sessionTabs]
  )
  const openStanding = useCallback(
    ({ session, tabId }: QuiboStandingSession) => {
      openSession(session.id)
      activateTabAndFocusPane(tabId, null)
      activateTerminalTabOnOwner(session.id, tabId, null)
    },
    [openSession]
  )
  return { standing, openStanding }
}
