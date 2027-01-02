import { foldSearchText } from '../locale-lowercase-index'
import { normalizeTypedName } from '../text/typed-name-normalization'

const foldAgentName = (name: string): string => normalizeTypedName(foldSearchText(name))

/** Ids win over names, and a name that matches as typed wins over one that matches only after folding. */
export function matchCustomAgents<T extends { id: string; name: string }>(
  entries: readonly T[],
  selector: string,
  foldNames: boolean
): T[] {
  const exact = entries.filter((entry) => entry.id === selector)
  if (exact.length > 0) {
    return exact
  }
  const typed = selector.toLowerCase()
  const named = entries.filter((entry) => entry.name.trim().toLowerCase() === typed)
  if (named.length > 0 || !foldNames) {
    return named
  }
  const folded = foldAgentName(selector)
  return entries.filter((entry) => foldAgentName(entry.name) === folded)
}
