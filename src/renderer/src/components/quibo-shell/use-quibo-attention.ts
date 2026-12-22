import { useMemo, useState } from 'react'
import type { QuiboSessionTab } from './QuiboAgentsView'
import type { QuiboNeedsYouRequest } from './QuiboNeedsYouView'
import { collectQuiboAttention, type QuiboAttentionItem } from './quibo-attention-items'
import type { QuiboShellState } from './use-quibo-shell-state'

type FactoryRequest = { id: number; tab: 'pipeline' | 'costs'; search: string }

const NO_FACTORY_REQUEST: FactoryRequest = { id: 0, tab: 'pipeline', search: '' }

/** What the bell lists, and the way from an item to the screen that acts on it. */
export function useQuiboAttention(
  state: QuiboShellState,
  sessionTabs: readonly QuiboSessionTab[],
  onSelectSession: (worktreeId: string) => void
) {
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
    setFactoryRequest(({ id }) => ({ id: id + 1, tab, search }))
    setSection('factory')
  }
  const openItem = (item: QuiboAttentionItem): void => {
    if (item.group === 'approvals') {
      setNeedsYouRequest({ key: item.key })
      setSection('needs-you')
      return
    }
    const session =
      item.group === 'waiting' && item.ticketSlug !== null
        ? sessionTabs.find((tab) => tab.ticketSlug === item.ticketSlug)
        : undefined
    if (session) {
      onSelectSession(session.id)
    } else {
      openFactory('pipeline', item.title)
    }
  }
  return { attention, factoryRequest, needsYouRequest, openFactory, openItem }
}
