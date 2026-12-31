import {
  getLegacyStatusListingOrder,
  type HookListenerState
} from '#shared/agent-hook-listener/listener-state'
import { isTmuxInnerSubject } from '#shared/agent-hook-listener/presence/tmux-selected-status'
import { serializeAgentStatusSubject } from '#shared/agent-status/contracts/agent-status-subject'
import type { RowAgentIdentity } from '../../identity/pane-agent-identities'
import type { ProgramStatusFacetStore } from '../program-status/facet-store'
import type { PaneWaitReasons } from '../wait-reason/pane-wait-reasons'
import type { CanonicalStatusRows } from './canonical-status-rows'
import type { EnrichedAgentHookEventPayload } from './status-row-types'
import { structuredStatusLegacyEvent } from './structured-status-event'

const UNORDERED_STATUS_ROW = Number.MAX_SAFE_INTEGER

export function combinedAgentStatusEntries(
  source: {
    state: HookListenerState
    programStatusFacets: Pick<ProgramStatusFacetStore, 'stitch'>
    waitReasons?: Pick<PaneWaitReasons, 'stitch'>
    /** A canonical terminal status's id, assigned when it was committed; absent for outputs
     *  that carry no id. */
    canonicalIdentity?: (subjectKey: string) => RowAgentIdentity | undefined
    canonicalStatus: CanonicalStatusRows
  },
  paneKey?: string
): EnrichedAgentHookEventPayload[] {
  if (
    paneKey !== undefined &&
    !source.state.lastStatusByPaneKey.has(paneKey) &&
    !source.canonicalStatus.subjectsByPane.has(paneKey)
  ) {
    return []
  }
  const rows: { entry: EnrichedAgentHookEventPayload; order: number }[] = []
  const legacy =
    paneKey === undefined
      ? source.state.lastStatusByPaneKey
      : source.state.lastStatusByPaneKey.has(paneKey)
        ? [[paneKey, source.state.lastStatusByPaneKey.get(paneKey)!] as const]
        : []
  for (const [paneKey, entry] of legacy) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Main admits enriched legacy rows; shared listeners expose only the base event type.
    const faceted = source.programStatusFacets.stitch(entry as EnrichedAgentHookEventPayload)
    rows.push({
      entry: source.waitReasons ? source.waitReasons.stitch(faceted) : faceted,
      order: getLegacyStatusListingOrder(source.state, paneKey) ?? UNORDERED_STATUS_ROW
    })
  }
  const parents =
    paneKey === undefined
      ? source.canonicalStatus.store.getParents()
      : [...(source.canonicalStatus.subjectsByPane.get(paneKey)?.values() ?? [])].flatMap(
          (subject) => source.canonicalStatus.store.getParent(subject) ?? []
        )
  for (const parent of parents) {
    if (!parent.status || isTmuxInnerSubject(parent.subject)) {
      continue
    }
    const subjectKey = serializeAgentStatusSubject(parent.subject)
    const entry = structuredStatusLegacyEvent(parent.status)
    const agentIdentity =
      entry.structuredHost || !source.canonicalIdentity
        ? undefined
        : source.canonicalIdentity(subjectKey)
    rows.push({
      entry: agentIdentity ? { ...entry, agentIdentity } : entry,
      order: source.canonicalStatus.listingOrder.get(subjectKey) ?? UNORDERED_STATUS_ROW
    })
  }
  return rows.sort((a, b) => a.order - b.order).map(({ entry }) => entry)
}
