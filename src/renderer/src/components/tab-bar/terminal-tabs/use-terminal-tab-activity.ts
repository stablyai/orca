import { useMemo, useState } from 'react'
import { useAppStoreEntry, useAppStoreFields } from '@/store/use-app-store-keys'
import { useLiveRuntimePaneTitles } from '../../../store/keyed-subscriptions/use-keyed-store-hooks'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { getPaneForegroundAgentsByTabId } from '@/components/sidebar/workspace-card/activity/worktree-card-status-inputs'
import {
  getTerminalTabActivityFlags,
  resolveTerminalTabActivityStatus,
  resolveTerminalTabProgramProgress,
  type TerminalTabActivityFlags,
  type TerminalTabActivityStatus
} from './terminal-tab-activity-status'

type TerminalTabActivity = {
  activityStatus: TerminalTabActivityStatus
  chatChildren: TerminalTabActivityFlags['chatChildren']
  /** Program-reported 0–100 from the pane driving `activityStatus`, if it reports one. */
  programProgress: number | undefined
}

type ActivityStatusInput = Parameters<typeof resolveTerminalTabActivityStatus>[0]
type TabForegroundEntries = ReturnType<ReturnType<typeof getPaneForegroundAgentsByTabId>['get']>

// Why: the foreground map gets a new identity on any pane's write; compare only this tab's entries.
function sameTabForegroundEntries(a: TabForegroundEntries, b: TabForegroundEntries): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.length !== b.length) {
    return false
  }
  return a.every(([paneKey, entry], index) => paneKey === b[index][0] && entry === b[index][1])
}

/** One tab's status selector; store writes that leave this tab's inputs untouched reuse the last answer. */
function createActivityStatusSelector(): (input: ActivityStatusInput) => TerminalTabActivity {
  let last: {
    tabId: string
    title: string
    launchAgent: ActivityStatusInput['tab']['launchAgent']
    flags: TerminalTabActivityFlags | undefined
    paneTitles: Record<number, string> | undefined
    ptyIds: string[] | undefined
    layoutRoot: NonNullable<ActivityStatusInput['terminalLayout']>['root'] | undefined
    foreground: TabForegroundEntries
    activity: TerminalTabActivity
  } | null = null
  return (input) => {
    const { id } = input.tab
    const flags = getTerminalTabActivityFlags(
      input.agentStatusByPaneKey,
      input.agentStatusEpoch,
      id
    )
    const foreground = input.paneForegroundAgentByPaneKey
      ? getPaneForegroundAgentsByTabId(input.paneForegroundAgentByPaneKey).get(id)
      : undefined
    if (
      last &&
      last.tabId === id &&
      last.title === input.tab.title &&
      last.launchAgent === input.tab.launchAgent &&
      last.flags === flags &&
      last.paneTitles === input.runtimePaneTitlesByTabId?.[id] &&
      last.ptyIds === input.ptyIdsByTabId?.[id] &&
      last.layoutRoot === input.terminalLayout?.root &&
      sameTabForegroundEntries(last.foreground, foreground)
    ) {
      return last.activity
    }
    const activityStatus = resolveTerminalTabActivityStatus(input, {
      flags,
      foreground: foreground ? Object.fromEntries(foreground) : undefined
    })
    const programProgress = resolveTerminalTabProgramProgress(activityStatus, flags)
    const chatChildren = flags?.chatChildren
    const activity =
      last?.activity.activityStatus === activityStatus &&
      last.activity.chatChildren?.running === chatChildren?.running &&
      last.activity.chatChildren?.held === chatChildren?.held &&
      last.activity.chatChildren?.unavailable === chatChildren?.unavailable &&
      Object.is(last.activity.programProgress, programProgress)
        ? last.activity
        : { activityStatus, programProgress, chatChildren }
    last = {
      tabId: id,
      title: input.tab.title,
      launchAgent: input.tab.launchAgent,
      flags,
      paneTitles: input.runtimePaneTitlesByTabId?.[id],
      ptyIds: input.ptyIdsByTabId?.[id],
      layoutRoot: input.terminalLayout?.root,
      foreground,
      activity
    }
    return activity
  }
}

/** A terminal tab's status glyph and progress share one subscription to the same pane flags. */
export function useTerminalTabActivity(
  tab: Pick<TerminalTab, 'id' | 'title' | 'launchAgent'>
): TerminalTabActivity {
  // Every store write reruns this per mounted tab; skip title heuristics when this tab's inputs held.
  const [selectActivityStatus] = useState(createActivityStatusSelector)
  const baselinePaneTitles = useAppStoreEntry('runtimePaneTitlesByTabId', tab.id)
  const livePaneTitles = useLiveRuntimePaneTitles(tab.id, baselinePaneTitles)
  const singleTabPaneTitles = useMemo(
    () => ({ [tab.id]: livePaneTitles }),
    [tab.id, livePaneTitles]
  )
  return useAppStoreFields(
    [
      'agentStatusByPaneKey',
      'agentStatusEpoch',
      'ptyIdsByTabId',
      'terminalLayoutsByTabId',
      'paneForegroundAgentByPaneKey'
    ],
    (s) =>
      selectActivityStatus({
        tab,
        agentStatusByPaneKey: s.agentStatusByPaneKey,
        agentStatusEpoch: s.agentStatusEpoch,
        runtimePaneTitlesByTabId: singleTabPaneTitles,
        ptyIdsByTabId: s.ptyIdsByTabId,
        terminalLayout: s.terminalLayoutsByTabId?.[tab.id],
        paneForegroundAgentByPaneKey: s.paneForegroundAgentByPaneKey
      })
  )
}
