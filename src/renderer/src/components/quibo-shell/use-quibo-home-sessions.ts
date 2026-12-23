import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { claimWaits } from '../../../../shared/quibo/waiting-agents'
import type { QuiboSessionTab } from './QuiboAgentsView'
import type { QuiboShellState } from './use-quibo-shell-state'

/** The agents and terminals the home card lists. */
export function useQuiboHomeSessions(
  state: Pick<QuiboShellState, 'snapshot' | 'activeComputer' | 'setSection'>,
  sessionTabs: readonly QuiboSessionTab[],
  handleSelectSession: (worktreeId: string) => void
) {
  const t = useTranslate()
  const { setSection } = state
  const claims = state.snapshot?.claims
  const computerLabel = state.activeComputer.label
  // Why: keep the full list for the active count; the home card only previews the first few.
  return useMemo(() => {
    const claimItems = (claims ?? []).map((claim) => {
      const waiting = claimWaits(claim.status)
      return {
        id: `claim:${claim.ticketId}`,
        title: `${claim.cardId} · ${claim.ticketTitle}`,
        subtitle: `${claim.role || t('quibo.shell.session.agent', 'Agent')} · ${claim.machineName}`,
        detail: t('quibo.shell.session.status', 'Status: {{status}}', {
          status: waiting ? t('quibo.shell.agents.waiting', 'Waiting') : claim.status
        }),
        waiting,
        onOpen: () => setSection('agents')
      }
    })
    const waitingItems = claimItems.filter((item) => item.waiting)
    if (claimItems.length > waitingItems.length) {
      return [...claimItems.filter((item) => !item.waiting), ...waitingItems]
    }
    const sessionItems = sessionTabs
      .filter((tab) => (tab.waiting ? waitingItems.length === 0 : tab.live))
      .map((tab) => ({
        id: tab.id,
        title: tab.label,
        subtitle: `${tab.subtitle} · ${computerLabel}`,
        detail: t('quibo.shell.session.activeTerminal', 'Active terminal session'),
        waiting: tab.waiting,
        onOpen: () => handleSelectSession(tab.id)
      }))
    return [...waitingItems, ...sessionItems]
  }, [claims, sessionTabs, computerLabel, setSection, handleSelectSession, t])
}
