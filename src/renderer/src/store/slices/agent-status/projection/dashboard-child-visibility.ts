import type { DashboardCard } from '#shared/agent-status/presentation/dashboard-snapshot'

type DashboardLineageCard = Pick<DashboardCard, 'paneKey' | 'parentPaneKey' | 'bucket'>

/** Child agents the dashboard hides because an agent above them is on the board; ones needing an answer always stay. */
export function hiddenDashboardChildren(
  cards: readonly DashboardLineageCard[],
  showIdle: boolean
): ReadonlySet<string> {
  const cardsByPaneKey = new Map(cards.map((card) => [card.paneKey, card]))
  const parentOf = (card: DashboardLineageCard) =>
    card.parentPaneKey ? cardsByPaneKey.get(card.parentPaneKey) : undefined
  const hidden = new Set<string>()
  for (const card of cards) {
    if (card.bucket === 'attention') {
      continue
    }
    const ancestors = new Map<string, DashboardLineageCard>()
    let ancestor = parentOf(card)
    while (ancestor && !ancestors.has(ancestor.paneKey)) {
      ancestors.set(ancestor.paneKey, ancestor)
      ancestor = parentOf(ancestor)
    }
    const inCycle = ancestors.has(card.paneKey)
    for (const { paneKey, bucket } of ancestors.values()) {
      const onBoard = showIdle || bucket !== 'idle'
      // In a cycle every agent is above every other, so the lowest pane key stays to stand for it.
      if (onBoard && (!inCycle || bucket === 'attention' || paneKey < card.paneKey)) {
        hidden.add(card.paneKey)
        break
      }
    }
  }
  return hidden
}
