import { emitBrowserExtensionEvent } from '../api-runtime/browser-extension-api-host'

/**
 * Chrome tab groups for extensions. Orca's tab strip does not draw them: they are the record an
 * extension reads back through tabs.groupId and chrome.tabGroups, kept for this app run.
 */

export const TAB_GROUP_ID_NONE = -1

export const TAB_GROUP_COLORS = [
  'grey',
  'blue',
  'red',
  'yellow',
  'green',
  'pink',
  'purple',
  'cyan',
  'orange'
] as const

export type BrowserExtensionTabGroup = {
  id: number
  windowId: number
  title: string
  color: (typeof TAB_GROUP_COLORS)[number]
  collapsed: boolean
  shared: boolean
}

type SessionGroups = {
  groups: Map<number, BrowserExtensionTabGroup>
  groupIdByTabId: Map<number, number>
}

const groupsBySession = new WeakMap<Electron.Session, SessionGroups>()
let nextGroupId = 1

function sessionGroups(sess: Electron.Session): SessionGroups {
  let state = groupsBySession.get(sess)
  if (!state) {
    state = { groups: new Map(), groupIdByTabId: new Map() }
    groupsBySession.set(sess, state)
  }
  return state
}

export function getBrowserExtensionTabGroupId(sess: Electron.Session, tabId: number): number {
  return groupsBySession.get(sess)?.groupIdByTabId.get(tabId) ?? TAB_GROUP_ID_NONE
}

export function listBrowserExtensionTabGroups(sess: Electron.Session): BrowserExtensionTabGroup[] {
  return [...(groupsBySession.get(sess)?.groups.values() ?? [])]
}

export function findBrowserExtensionTabGroup(
  sess: Electron.Session,
  groupId: number
): BrowserExtensionTabGroup | null {
  return groupsBySession.get(sess)?.groups.get(groupId) ?? null
}

function emitGroupEvent(
  sess: Electron.Session,
  event: 'onCreated' | 'onUpdated' | 'onRemoved',
  group: BrowserExtensionTabGroup
): void {
  emitBrowserExtensionEvent({ session: sess }, 'tabGroups', event, [{ ...group }])
}

function dropIfEmpty(sess: Electron.Session, groupId: number): void {
  const state = sessionGroups(sess)
  const group = state.groups.get(groupId)
  if (group && ![...state.groupIdByTabId.values()].includes(groupId)) {
    state.groups.delete(groupId)
    emitGroupEvent(sess, 'onRemoved', group)
  }
}

/** Moves a tab into a group (or out, with TAB_GROUP_ID_NONE); true when its group changed. */
export function setBrowserExtensionTabGroup(
  sess: Electron.Session,
  tabId: number,
  groupId: number
): boolean {
  const previous = getBrowserExtensionTabGroupId(sess, tabId)
  if (previous === groupId) {
    return false
  }
  const state = sessionGroups(sess)
  if (groupId === TAB_GROUP_ID_NONE) {
    state.groupIdByTabId.delete(tabId)
  } else {
    state.groupIdByTabId.set(tabId, groupId)
  }
  if (previous !== TAB_GROUP_ID_NONE) {
    dropIfEmpty(sess, previous)
  }
  return true
}

/** A discarded or evicted tab whose id changed stays in its group without dropping the group. */
export function replaceBrowserExtensionGroupedTab(
  sess: Electron.Session,
  removedTabId: number,
  addedTabId: number,
  options?: {
    targetWindowId?: number
    hasLiveTabInWindow?: (tabId: number, windowId: number) => boolean
  }
): void {
  const state = groupsBySession.get(sess)
  const groupId = state?.groupIdByTabId.get(removedTabId)
  if (!state || groupId === undefined) {
    return
  }
  if (removedTabId !== addedTabId) {
    state.groupIdByTabId.delete(removedTabId)
    state.groupIdByTabId.set(addedTabId, groupId)
  }
  const group = state.groups.get(groupId)
  const targetWindowId = options?.targetWindowId
  if (
    group &&
    targetWindowId !== undefined &&
    group.windowId !== targetWindowId &&
    ![...state.groupIdByTabId.entries()].some(
      ([memberTabId, memberGroupId]) =>
        memberGroupId === groupId &&
        memberTabId !== addedTabId &&
        Boolean(options?.hasLiveTabInWindow?.(memberTabId, group.windowId))
    )
  ) {
    group.windowId = targetWindowId
    emitGroupEvent(sess, 'onUpdated', group)
  }
}

export function createBrowserExtensionTabGroup(
  sess: Electron.Session,
  windowId: number
): BrowserExtensionTabGroup {
  const group: BrowserExtensionTabGroup = {
    id: nextGroupId++,
    windowId,
    title: '',
    color: 'grey',
    collapsed: false,
    shared: false
  }
  sessionGroups(sess).groups.set(group.id, group)
  emitGroupEvent(sess, 'onCreated', group)
  return group
}

export function updateBrowserExtensionTabGroup(
  sess: Electron.Session,
  group: BrowserExtensionTabGroup,
  changes: Partial<Pick<BrowserExtensionTabGroup, 'title' | 'color' | 'collapsed'>>
): BrowserExtensionTabGroup {
  if (changes.title !== undefined) {
    group.title = changes.title
  }
  if (changes.color !== undefined) {
    group.color = changes.color
  }
  if (changes.collapsed !== undefined) {
    group.collapsed = changes.collapsed
  }
  emitGroupEvent(sess, 'onUpdated', group)
  return { ...group }
}
