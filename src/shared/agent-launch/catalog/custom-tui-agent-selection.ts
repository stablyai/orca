import type { CustomTuiAgent } from './custom-tui-agents'

/** Find one named custom agent by id or name.
 *
 *  Exact ids win over exact names, and case-insensitive matches come last, so a caller naming an
 *  entry never gets a different one by accident. An ambiguous match (two entries share a name) is
 *  no match: the caller refuses rather than launching an entry the user did not name. */
export function findCustomTuiAgent(
  entries: readonly CustomTuiAgent[],
  selector: string
): CustomTuiAgent | undefined {
  const wanted = selector.trim()
  if (!wanted) {
    return undefined
  }
  const exactId = entries.filter((entry) => entry.id === wanted)
  if (exactId.length === 1) {
    return exactId[0]
  }
  if (exactId.length > 1) {
    return undefined
  }
  const exactName = entries.filter((entry) => entry.name === wanted)
  if (exactName.length === 1) {
    return exactName[0]
  }
  if (exactName.length > 1) {
    return undefined
  }
  const lowered = wanted.toLowerCase()
  const byId = entries.filter((entry) => entry.id.toLowerCase() === lowered)
  if (byId.length === 1) {
    return byId[0]
  }
  if (byId.length > 1) {
    return undefined
  }
  const byName = entries.filter((entry) => entry.name.toLowerCase() === lowered)
  return byName.length === 1 ? byName[0] : undefined
}

/** The entries a caller may name, for a refusal that lists what is available. */
export function describeCustomTuiAgents(entries: readonly CustomTuiAgent[]): string {
  return entries.map((entry) => `${entry.id} (${entry.name})`).join(', ')
}
