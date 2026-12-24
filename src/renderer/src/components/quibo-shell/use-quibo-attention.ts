import { useMemo, useState } from 'react'
import type { QuiboNeedsYouRequest } from './QuiboNeedsYouView'
import { pipelineTicketElement } from './QuiboPipelineRow'
import { collectQuiboAttention, type QuiboAttentionItem } from './quibo-attention-items'
import { engineItemIdentity } from './quibo-work-items'
import type { QuiboShellState } from './use-quibo-shell-state'
import type { QuiboTicketDrawerState } from './use-quibo-ticket-drawer'

type FactoryRequest = { id: number; tab: 'pipeline' | 'costs'; search: string }

const NO_FACTORY_REQUEST: FactoryRequest = { id: 0, tab: 'pipeline', search: '' }

/** What the bell lists, and the way from an item to the screen that acts on it. */
export function useQuiboAttention(state: QuiboShellState, drawer: QuiboTicketDrawerState) {
  const { activeComputer, activeOrg, orgsLoading, snapshot, fleet, workItems, setSection } = state
  const orgsFailed = state.orgsError !== null
  const attention = useMemo(
    () =>
      collectQuiboAttention({
        activeComputer,
        activeOrg,
        orgsLoading,
        orgsFailed,
        snapshot,
        fleet,
        workItems
      }),
    [activeComputer, activeOrg, orgsLoading, orgsFailed, snapshot, fleet, workItems]
  )

  // Each request remounts the Pipeline section on a tab or ticket; leaving it forgets the request.
  const [factoryRequest, setFactoryRequest] = useState(NO_FACTORY_REQUEST)
  if (factoryRequest !== NO_FACTORY_REQUEST && state.section !== 'factory') {
    setFactoryRequest(NO_FACTORY_REQUEST)
  }
  const [needsYouRequest, setNeedsYouRequest] = useState<QuiboNeedsYouRequest | null>(null)
  if (needsYouRequest && state.section !== 'needs-you') {
    setNeedsYouRequest(null)
  }

  const openFactory = (tab: FactoryRequest['tab'], search = ''): void => {
    drawer.list.close()
    setFactoryRequest(({ id }) => ({ id: id + 1, tab, search }))
    setSection('factory')
  }
  const openItem = (item: QuiboAttentionItem): void => {
    const approval = workItems.approvals.find(({ key }) => key === item.key)
    const identity = approval && engineItemIdentity(approval, approval.ticketId)
    const ticket = workItems.tickets.find((listed) =>
      identity ? engineItemIdentity(listed, listed.id) === identity : listed.key === item.key
    )
    // Pipeline lists only the selected organisation's tickets.
    if (ticket && ticket.source?.orgName === activeOrg?.name) {
      const { key, id } = ticket
      openFactory('pipeline')
      drawer.openIn('factory', { kind: 'engine', key, id }, () => pipelineTicketElement(key))
    } else {
      setNeedsYouRequest({ key: item.key })
      setSection('needs-you')
    }
  }
  return {
    attention,
    factoryRequest,
    needsYouRequest,
    openFactory,
    openItem,
    forgetFactoryRequest: () => setFactoryRequest(NO_FACTORY_REQUEST)
  }
}
