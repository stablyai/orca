import { useEffect, useState } from 'react'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'
import { agentPickerGroupedAgents } from '#shared/agent-launch/picker/agent-launch-picker-groups'

/** Saved lists answer within this; past it the list shows with what is known. */
const SETTLE_MS = 400

const unanswered = ({ catalog, catalogRead }: AgentPickerEntry): boolean =>
  (catalogRead === undefined || catalogRead === 'pending') &&
  catalog.origin === 'unknown' &&
  !catalog.unavailable &&
  !catalog.listingInProgress

/** The agents that get a group, decided once the first answers are in; undefined until then. */
export function useGroupedAgents(
  entries: readonly AgentPickerEntry[],
  agent: TuiAgent | null,
  loading: boolean
): ReadonlySet<TuiAgent> | undefined {
  const [grouped, setGrouped] = useState<ReadonlySet<TuiAgent>>()
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    if (loading) {
      return
    }
    const timer = setTimeout(() => setWaited(true), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [loading])
  if (!grouped && !loading && (waited || !entries.some(unanswered))) {
    setGrouped(agentPickerGroupedAgents(entries, agent))
  }
  return grouped
}
