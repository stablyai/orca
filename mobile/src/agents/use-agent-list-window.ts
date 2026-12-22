import { useMemo, useState } from 'react'
import { recomputeOn } from '../hooks/recompute-on'
import {
  getDisclosureChoice,
  setDisclosureChoice,
  toggleDisclosure
} from '../worktree/agent-lineage/agent-child-disclosure'
import type { AgentListGroupBy, AgentListSection } from './agent-list-model'
import {
  AGENT_LIST_PAGE,
  buildAgentListWindow,
  settleAgentListPaging,
  toggleAgentListSection,
  GROUPS_PER_PAGE
} from './agent-list-window'
import type { AgentSectionListActions } from './MobileAgentSectionList'

const NO_GROUPS: ReadonlySet<string> = new Set()

export function useAgentListWindow(
  sections: readonly AgentListSection[],
  options: {
    groupBy: AgentListGroupBy
    searching: boolean
    active: boolean
    latchKey: string
    resetKey: string
  }
) {
  const { groupBy, searching, active } = options
  const grouped = groupBy !== 'status' && !searching
  const [kept, setPaging] = useState(() => settleAgentListPaging(null, options, sections, grouped))
  // Settled while rendering, so a new view never draws a frame with the old one's paging.
  const paging = settleAgentListPaging(kept, options, sections, grouped)
  if (paging !== kept) {
    setPaging(paging)
  }
  const listWindow = useMemo(
    () =>
      // Keyed on `paging`, which a toggle replaces with equal fields, and on return from Feed.
      recomputeOn([paging, active], () =>
        buildAgentListWindow(sections, {
          groupBy,
          searching,
          shown: paging.shown,
          groupsShown: paging.groupsShown,
          workersShown: paging.workersShown,
          openByDefault: paging.openByDefault ?? NO_GROUPS,
          disclosure: getDisclosureChoice
        })
      ),
    [sections, groupBy, searching, paging, active]
  )
  const sectionActions = useMemo<AgentSectionListActions>(
    () => ({
      onToggle: (key) => {
        toggleDisclosure(key)
        setPaging((current) => ({ ...current }))
      },
      onToggleSection: (entry) => {
        if (entry.disclosureKey) {
          setDisclosureChoice(entry.disclosureKey, !entry.open)
        }
        setPaging((current) => toggleAgentListSection(current, entry))
      },
      onShowMore: (key, shown) =>
        setPaging((current) => ({
          ...current,
          shown: { ...current.shown, [key]: shown + AGENT_LIST_PAGE }
        })),
      onShowMoreWorkers: (key) =>
        setPaging((current) => ({
          ...current,
          workersShown: {
            ...current.workersShown,
            [key]: (current.workersShown[key] ?? AGENT_LIST_PAGE) + AGENT_LIST_PAGE
          }
        })),
      onShowMoreGroups: () =>
        setPaging((current) => ({ ...current, groupsShown: current.groupsShown + GROUPS_PER_PAGE }))
    }),
    []
  )
  return { listWindow, sectionActions }
}
