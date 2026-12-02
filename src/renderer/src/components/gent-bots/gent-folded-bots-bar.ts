import type { BotPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'
import { gentDefaultFacesOn } from './gent-bot-faces'

/** Gent's folded Bots bar shows only bots that are unread or need you; Orca's shows every bot. */
export function gentFoldedBarShows(signal: BotPreviewSignal | null): boolean {
  return !gentDefaultFacesOn() || signal === 'attention' || signal === 'unread'
}

/** With so few faces left, Gent keeps them beside the Bots label instead of in the middle of the bar. */
export function gentFoldedBarStartsAtLabel(): boolean {
  return gentDefaultFacesOn()
}
