import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { BotBoardCard, BotBoardSnapshot } from '../../../../../shared/bots/bot-board-snapshot'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { botSidebarEntryKey } from '../hosts/bot-sidebar-entry-keys'
import { useBotBoardCard } from './use-bot-board-card'
import type { BotDashboardFact } from './use-bot-dashboard-facts'

/** Renders nothing: runs one bot's card hooks and reports the card when it changes. */
const BotBoardCardSource = memo(function BotBoardCardSource({
  fact,
  onCard
}: {
  fact: BotDashboardFact
  onCard: (card: BotBoardCard) => void
}): null {
  const card = useBotBoardCard(fact)
  // Keyed by its text: a fresh but equal card each render must not re-report. The ref, set before
  // effects run, hands the effect this render's card (an effect event reported the previous one).
  const signature = JSON.stringify(card)
  const latest = useRef(card)
  useLayoutEffect(() => {
    latest.current = card
  })
  useEffect(() => onCard(latest.current), [signature, onCard])
  return null
})

/** The board's cards in the facts' order: mount `sources` once, read `snapshot` where it renders. */
export function useBotBoardSnapshot(
  facts: readonly BotDashboardFact[],
  groups: readonly BotGroup[]
): { snapshot: BotBoardSnapshot; sources: React.ReactNode } {
  const [cardsByKey, setCardsByKey] = useState<ReadonlyMap<string, BotBoardCard>>(new Map())
  const [onCard] = useState(
    () =>
      (card: BotBoardCard): void =>
        setCardsByKey((current) => new Map(current).set(card.key, card))
  )
  const snapshot = useMemo(
    () => ({
      cards: facts.flatMap((fact) => cardsByKey.get(fact.key) ?? []),
      groups: groups.map((group) => ({ key: botSidebarEntryKey(group), name: group.name }))
    }),
    [facts, groups, cardsByKey]
  )
  const sources = facts.map((fact) => (
    <BotBoardCardSource key={fact.key} fact={fact} onCard={onCard} />
  ))
  return { snapshot, sources }
}
