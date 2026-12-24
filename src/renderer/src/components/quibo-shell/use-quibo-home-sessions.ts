import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { claimWaits } from '../../../../shared/quibo/waiting-agents'
import type { QuiboSessionTab } from './QuiboAgentsView'
import { formatComputerName } from './QuiboTopBar'
import { standingRoleName, type useQuiboStandingSessions } from './use-quibo-standing-sessions'
import type { QuiboShellState } from './use-quibo-shell-state'

/** The agents and terminals the home card lists. */
export function useQuiboHomeSessions(
  state: Pick<QuiboShellState, 'snapshot' | 'setSection'>,
  sessionTabs: readonly QuiboSessionTab[],
  handleSelectSession: (worktreeId: string) => void,
  { standing, openStanding }: ReturnType<typeof useQuiboStandingSessions>
) {
  const t = useTranslate()
  const { setSection } = state
  const claims = state.snapshot?.claims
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
      .filter((tab) => (tab.waiting ? waitingItems.length === 0 : tab.agent))
      .map((tab) => {
        // One row for each session, because the rows are the live count.
        const agents = standing.filter(({ session }) => session.id === tab.id)
        return { tab, agents }
      })
      .map(({ tab, agents }) => ({
        id: tab.id,
        title: agents.map(({ role }) => standingRoleName(t, role)).join(', ') || tab.label,
        subtitle: `${tab.subtitle} · ${formatComputerName(tab.computerName)}`,
        detail: t('quibo.shell.session.activeTerminal', 'Active terminal session'),
        waiting: tab.waiting,
        onOpen: () => (agents[0] ? openStanding(agents[0]) : handleSelectSession(tab.id))
      }))
    return [...waitingItems, ...sessionItems]
  }, [claims, sessionTabs, setSection, handleSelectSession, standing, openStanding, t])
}
