// Direct live-title and pane-start-fact diffing on an unchanged projected layout.

import { sameJson } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  extractPublishedPaneBinding,
  extractPublishedPaneTree,
  hasUniquePublishedRecordKeys
} from '../../../../shared/workspace-layout/published-layout/workspace-layout-pane-records'
import type {
  PublishedPaneBinding,
  PublishedPaneTree,
  WorkspaceLayoutRecordChange
} from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { PaneLaidFact } from './pane-start-statuses'

export type LiveFacts = {
  titles: (string | null)[]
  starts: (PaneLaidFact | null)[] | null
}

type ShownLiveSnapshot = {
  projected: { layout: PublishedWorkspaceLayout }
  facts: LiveFacts
  layout: PublishedWorkspaceLayout
}

function samePaneLaidFact(left: PaneLaidFact | null, right: PaneLaidFact | null): boolean {
  if (left === right) {
    return true
  }
  if (!left || !right) {
    return false
  }
  const sameLaunch =
    left.launchStatus === right.launchStatus ||
    (left.launchStatus !== undefined &&
      right.launchStatus !== undefined &&
      left.launchStatus.agent === right.launchStatus.agent &&
      left.launchStatus.prompt === right.launchStatus.prompt)
  return (
    left.status === right.status &&
    left.reason === right.reason &&
    left.exitCode === right.exitCode &&
    left.resumeOutcome === right.resumeOutcome &&
    left.codexRestartKeptOldAccount === right.codexRestartKeptOldAccount &&
    sameLaunch
  )
}

export function sameLiveFacts(left: LiveFacts, right: LiveFacts): boolean {
  if (left.titles.length !== right.titles.length) {
    return false
  }
  for (let i = 0; i < left.titles.length; i++) {
    if (left.titles[i] !== right.titles[i]) {
      return false
    }
  }
  if (left.starts === right.starts) {
    return true
  }
  if (!left.starts || !right.starts || left.starts.length !== right.starts.length) {
    return false
  }
  for (let i = 0; i < left.starts.length; i++) {
    if (!samePaneLaidFact(left.starts[i]!, right.starts[i]!)) {
      return false
    }
  }
  return true
}

const uniqueRecordKeysByLayout = new WeakMap<PublishedWorkspaceLayout, boolean>()

export function hasUniqueKeys(layout: PublishedWorkspaceLayout): boolean {
  let unique = uniqueRecordKeysByLayout.get(layout)
  if (unique === undefined) {
    unique = hasUniquePublishedRecordKeys(layout)
    uniqueRecordKeysByLayout.set(layout, unique)
  }
  return unique
}

/** Fast path when only live titles or pane start facts changed on the exact same projected layout. */
export function diffSameProjectionLiveFacts(
  key: string,
  previous: ShownLiveSnapshot,
  current: ShownLiveSnapshot
): WorkspaceLayoutRecordChange | null {
  const baseTabs = current.projected.layout.tabs
  const prevTabs = previous.layout.tabs
  const currTabs = current.layout.tabs
  const prevTitles = previous.facts.titles
  const currTitles = current.facts.titles
  const prevStarts = previous.facts.starts
  const currStarts = current.facts.starts
  const paneTreesSet: PublishedPaneTree[] = []
  const bindingsSet: PublishedPaneBinding[] = []
  const bindingsRemoved: string[] = []
  let paneIndex = 0
  for (let tabIdx = 0; tabIdx < baseTabs.length; tabIdx++) {
    const baseTab = baseTabs[tabIdx]!
    if (!baseTab.terminal) {
      continue
    }
    const basePanes = baseTab.terminal.panes
    let tabTitleChanged = false
    for (let pIdx = 0; pIdx < basePanes.length; pIdx++) {
      const i = paneIndex++
      const basePane = basePanes[pIdx]!
      const prevTitle = prevTitles[i] ?? null
      const currTitle = currTitles[i] ?? null
      const prevEffTitle = prevTitle !== null ? prevTitle : basePane.liveTitle
      const currEffTitle = currTitle !== null ? currTitle : basePane.liveTitle
      if (prevEffTitle !== currEffTitle) {
        tabTitleChanged = true
      }
      const prevStart = prevStarts?.[i] ?? null
      const currStart = currStarts?.[i] ?? null
      if (!samePaneLaidFact(prevStart, currStart)) {
        const prevBinding = extractPublishedPaneBinding(prevTabs[tabIdx]!.terminal!.panes[pIdx]!)
        const currBinding = extractPublishedPaneBinding(currTabs[tabIdx]!.terminal!.panes[pIdx]!)
        if (!sameJson(prevBinding, currBinding)) {
          if (currBinding !== null) {
            bindingsSet.push(currBinding)
          } else {
            bindingsRemoved.push(basePane.leafId)
          }
        }
      }
    }
    if (tabTitleChanged) {
      const tree = extractPublishedPaneTree(currTabs[tabIdx]!)
      if (tree) {
        paneTreesSet.push(tree)
      }
    }
  }
  if (paneTreesSet.length === 0 && bindingsSet.length === 0 && bindingsRemoved.length === 0) {
    return null
  }
  return {
    key,
    change: 'records',
    ...(paneTreesSet.length > 0 ? { paneTrees: { set: paneTreesSet } } : {}),
    ...(bindingsSet.length > 0 || bindingsRemoved.length > 0
      ? {
          bindings: {
            ...(bindingsSet.length > 0 ? { set: bindingsSet } : {}),
            ...(bindingsRemoved.length > 0 ? { removed: bindingsRemoved } : {})
          }
        }
      : {})
  }
}
