import type { BotResultPlace } from '#shared/bots/connectors/bot-result-places'
import { explicitRefSourceOf, isChatAppSource } from '#shared/connectors/chat-app-registry'
import { parseLinearIssueInput } from '#shared/linear/links'
import { filterWorkspaceComboboxOptions } from './automation-picker-search'

export const isResultsLink = (typed: string): boolean => /^https?:\/\//i.test(typed)

/** The Linear issue typed text means. In the search of all places only a link or a key in capitals does, as
 *  a channel may be called team-99. */
export function typedIssueKey(typed: string, onlyIssues: boolean): string | undefined {
  const key = parseLinearIssueInput(typed)?.identifier
  return onlyIssues || isResultsLink(typed) || key === typed ? key : undefined
}

/** Whether typed text may be a channel's name, id, ref or link, for the bot's computer to look up. */
export function mayBeChannel(typed: string): boolean {
  const source = explicitRefSourceOf(typed)
  return typed !== '' && (source === null || isChatAppSource(source))
}

/** The places whose names fit. A link fits none: which place it is, only the bot's computer can tell. */
export function matchingPlaces(places: readonly BotResultPlace[], typed: string) {
  if (isResultsLink(typed)) {
    return []
  }
  // Its # would rank "#harbor-releases" above "#releases" for "rele".
  const named = places.map((place) => ({
    place,
    displayName: place.name.replace(/^#/, ''),
    project: place.workspace
  }))
  return filterWorkspaceComboboxOptions(named, typed.replace(/^#/, '')).map(({ place }) => place)
}

/** Whether a listed place is the saved one, which before refs was an id alone. */
export const isSavedPlace = (ref: string, saved: string): boolean =>
  ref === saved.replace(/^feishu:/i, 'lark:') ||
  (/^[A-Z0-9]+$/.test(saved) && ref.startsWith('slack:') && ref.endsWith(`:${saved}`))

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
