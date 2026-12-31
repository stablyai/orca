import type { BotResultPlace } from '#shared/bots/connectors/bot-result-places'
import { matchingPlaces as matchingPlacesBy } from '#shared/automations/bot-results-choices'
import { filterWorkspaceComboboxOptions } from './automation-picker-search'

export { isSavedPlace, mayBeChannel, typedIssueKey } from '#shared/automations/bot-results-choices'

export const matchingPlaces = (places: readonly BotResultPlace[], typed: string) =>
  matchingPlacesBy(places, typed, filterWorkspaceComboboxOptions)

const nameOf = (text: string): string => text.trim().replace(/^#/, '').toLowerCase()

/** The row Enter picks for what is typed: the one of that very name, else the first place. None while an
 *  answer may still change that, where several have the name, or for "Nowhere" while it may be a channel. */
export function rowForTyped(
  rows: readonly { id: string; title: string; fixed?: true }[],
  typed: string,
  waiting: boolean
): string {
  const exact = rows.filter(({ title }) => nameOf(title) === nameOf(typed))
  const places = rows.filter(({ fixed }) => !fixed)
  const picked = exact[0] ?? places[0] ?? rows[0]
  const isUnsure = waiting || exact.length > 1 || (picked?.fixed && places.length > 0)
  return isUnsure ? '' : (picked?.id ?? '')
}
