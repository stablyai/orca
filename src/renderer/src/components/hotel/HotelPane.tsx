import { useCallback } from 'react'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { useWindowStreamVisible } from '@/lib/window-activity/use-window-stream-visibility'
import { revealDashboardAgent } from '../dashboard/navigation/reveal-dashboard-agent'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { HotelOffice } from './HotelOffice'
import { useHotelPopulation } from './use-hotel-residents'
import { useHotelMail } from './use-hotel-mail'
import type { HotelResident } from './model/hotel-residents'

/** The live office; mounted only while its tab is showing, so hidden tabs observe nothing. */
export default function HotelPane({ isActive }: { isActive: boolean }): React.JSX.Element {
  const windowVisible = useWindowStreamVisible()
  const running = isActive && windowVisible
  const population = useHotelPopulation(running)
  const { mail, status } = useHotelMail({
    active: running,
    hosts: population.hosts,
    residents: population.residents
  })
  const prefersReducedMotion = usePrefersReducedMotion()
  // Opening goes to the conversation that exists; it never starts a new one.
  const openConversation = useCallback((resident: HotelResident) => {
    const parsedHost = parseExecutionHostId(resident.reveal.executionHostId)
    revealDashboardAgent({
      repoId: resident.projectId,
      worktreeId: resident.reveal.worktreeId,
      ...(parsedHost ? { executionHostId: parsedHost.id } : {}),
      tabId: resident.reveal.tabId,
      leafId: resident.reveal.leafId
    })
  }, [])
  return (
    <HotelOffice
      residents={population.residents}
      hosts={population.hosts}
      seating={population.seating}
      zoneNames={population.zoneNames}
      asleep={population.asleep}
      mail={mail}
      mailStatus={status}
      running={running}
      prefersReducedMotion={prefersReducedMotion}
      onOpenConversation={openConversation}
    />
  )
}
