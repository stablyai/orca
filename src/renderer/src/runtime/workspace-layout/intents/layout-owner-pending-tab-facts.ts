// Pending opens supply window-only labels/browser facts until main’s frame draws them; main owns layout, so frame builds temporarily treat these facts as stored content.

import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  BROWSER_TAB_LAYOUT_FIELDS,
  BROWSER_TAB_WORKSPACE_FIELDS,
  type LayoutContentFacts
} from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import { omitStoredFields } from '../../../../../shared/workspace-layout/persistence/stored-record-fields'

export type PendingTabFacts = {
  worktreeId: string
  tabId: string
  label: string
  browser?: { record: BrowserWorkspace; pages: BrowserPage[] }
}

const pending = new Map<string, PendingTabFacts>()

/** Kept until the release, which is a no-op once a later expectation for the tab replaced it. */
export function expectTabFacts(facts: PendingTabFacts): () => void {
  pending.set(facts.tabId, facts)
  return () => {
    if (pending.get(facts.tabId) === facts) {
      pending.delete(facts.tabId)
    }
  }
}

/** `facts` with the pending tabs of `keys` added where the store had none of their own. */
export function withPendingTabFacts(
  facts: LayoutContentFacts,
  keys: readonly string[]
): LayoutContentFacts {
  const entries = [...pending.values()].filter((entry) => keys.includes(entry.worktreeId))
  if (entries.length === 0) {
    return facts
  }
  const tabLabels = { ...facts.tabLabels }
  const browserTabs = { ...facts.browserTabs }
  const browserPagesByWorkspace = { ...facts.browserPagesByWorkspace }
  for (const { worktreeId, tabId, label, browser } of entries) {
    if (tabLabels[worktreeId]?.[tabId] === undefined) {
      tabLabels[worktreeId] = { ...tabLabels[worktreeId], [tabId]: label }
    }
    if (!browser) {
      continue
    }
    const id = browser.record.id
    if (!browserTabs[worktreeId]?.[id]) {
      const live = omitStoredFields(browser.record, [
        ...BROWSER_TAB_LAYOUT_FIELDS,
        ...BROWSER_TAB_WORKSPACE_FIELDS
      ])
      browserTabs[worktreeId] = { ...browserTabs[worktreeId], [id]: { ...live, loading: false } }
    }
    if (!browserPagesByWorkspace[id]?.length) {
      browserPagesByWorkspace[id] = browser.pages.map((page) => ({ ...page, loading: false }))
    }
  }
  return { ...facts, tabLabels, browserTabs, browserPagesByWorkspace }
}

const NO_BROWSER_TAB_IDS: readonly string[] = []

/** Browser tab ids in `worktreeId` currently waiting on their first published frame. */
export function pendingBrowserTabIds(worktreeId: string): readonly string[] {
  if (pending.size === 0) {
    return NO_BROWSER_TAB_IDS
  }
  let ids: string[] | undefined
  for (const entry of pending.values()) {
    if (entry.worktreeId === worktreeId && entry.browser) {
      ids ??= []
      ids.push(entry.browser.record.id)
    }
  }
  return ids ?? NO_BROWSER_TAB_IDS
}

export function _resetPendingTabFactsForTests(): void {
  pending.clear()
}
