import { useEffect } from 'react'
import { track } from '@/diagnostics/telemetry/telemetry'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { isFirstShowing } from './corner-card-turns'

type PromoCardAction = EventProps<'promo_card_action'>

export function trackPromoCard(
  card: PromoCardAction['card'],
  action: PromoCardAction['action']
): void {
  track('promo_card_action', { card, action })
}

/** Counts a card once per profile, however often it comes back before it is answered. */
export function PromoCardImpression({ card }: { card: PromoCardAction['card'] }): null {
  useTrackPromoCardShown(card, true)
  return null
}

export function useTrackPromoCardShown(card: PromoCardAction['card'], shown: boolean): void {
  useEffect(() => {
    if (shown && isFirstShowing(card)) {
      trackPromoCard(card, 'shown')
    }
  }, [card, shown])
}
