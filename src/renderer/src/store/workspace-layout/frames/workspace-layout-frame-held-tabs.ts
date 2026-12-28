import { annotateBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
// Build slices without set: pending window commands keep tabs as drawn (including removal/placement); other tabs and order follow main, retaining hidden chat launch slots.

import type {
  Tab,
  TabGroup,
  TabGroupLayoutNode
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { pruneTabGroupLayoutForGroups } from '../../slices/tabs/tabs-hydration'
import { isAgentSessionSlotTabId } from '../../../../../shared/agent-session/view/agent-session-slot-tab-id'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { isSplitLandingGroup } from '../../slices/tabs/split-landing-groups'
import { isEditorTabContentType } from '../../slices/editor/tabs/editor-tab-content-type'
import { heldTabsInMainGroups } from './workspace-layout-frame-held-tab-groups'
import { frameTreeWithHeldEmptyGroups } from './held-empty-group-tree'
import type { LayoutFrameSlices } from './workspace-layout-frame-slices'
import type { LayoutFrameStoreState } from './workspace-layout-frame-store-patch'

export type HeldDrawnTabs = {
  /** By tab-bar or entity id. */
  isTabHeld: (workspace: string, id: string) => boolean
  isGroupLayoutHeld: (workspace: string) => boolean
  /** A held tab that shows only in main's groups (heldTabsInMainGroups). */
  keepsInMainGroups?: (workspace: string, id: string) => boolean
}

export const NO_HELD_TABS: HeldDrawnTabs = {
  isTabHeld: () => false,
  isGroupLayoutHeld: () => false
}

export function eitherHeld(a: HeldDrawnTabs, b: HeldDrawnTabs | undefined): HeldDrawnTabs {
  if (!b) {
    return a
  }
  return {
    isTabHeld: (workspace, id) => a.isTabHeld(workspace, id) || b.isTabHeld(workspace, id),
    isGroupLayoutHeld: (workspace) =>
      a.isGroupLayoutHeld(workspace) || b.isGroupLayoutHeld(workspace),
    keepsInMainGroups: (workspace, id) =>
      (a.keepsInMainGroups?.(workspace, id) ?? false) ||
      (b.keepsInMainGroups?.(workspace, id) ?? false)
  }
}

/** `built`'s records with the held ones as `existing` has them: kept, dropped or added. */
function asDrawn<T>(
  existing: readonly T[] | undefined,
  built: T[] | undefined,
  heldIds: ReadonlySet<string>,
  idOf: (record: T) => string
): T[] | undefined {
  const drawn = new Map(
    (existing ?? []).filter((record) => heldIds.has(idOf(record))).map((r) => [idOf(r), r])
  )
  if (drawn.size === 0 && !(built ?? []).some((record) => heldIds.has(idOf(record)))) {
    return built
  }
  const builtIds = new Set((built ?? []).map(idOf))
  const records = [
    ...(built ?? []).flatMap((record) => {
      const id = idOf(record)
      return heldIds.has(id) ? (drawn.has(id) ? [drawn.get(id)!] : []) : [record]
    }),
    ...[...drawn.values()].filter((record) => !builtIds.has(idOf(record)))
  ]
  return records.length > 0 || built ? records : undefined
}

/** Main's order without the held tabs, each held tab put back after its neighbour in the store. */
export function heldOrder(
  built: TabGroup | undefined,
  existing: TabGroup | undefined,
  heldIds: ReadonlySet<string>
): string[] {
  const order = (built?.tabOrder ?? []).filter((id) => !heldIds.has(id))
  const drawnOrder = existing?.tabOrder ?? []
  drawnOrder.forEach((id, index) => {
    if (!heldIds.has(id)) {
      return
    }
    const before = drawnOrder
      .slice(0, index)
      .toReversed()
      .find((previous) => order.includes(previous))
    order.splice(before === undefined ? 0 : order.indexOf(before) + 1, 0, id)
  })
  return order
}

function heldGroups(
  existing: readonly TabGroup[],
  built: readonly TabGroup[],
  heldIds: ReadonlySet<string>,
  /** A held tab the user was on, moved into this group: shown there. */
  shownTabId?: string,
  /** Groups an empty-group create or close holds: drawn as the window has them. */
  heldGroupIds: ReadonlySet<string> = new Set()
): TabGroup[] {
  const touches = (group: TabGroup | undefined): boolean =>
    group?.tabOrder.some((id) => heldIds.has(id)) ?? false
  const existingById = new Map(existing.map((group) => [group.id, group]))
  const builtIds = new Set(built.map((group) => group.id))
  const reconcile = (main: TabGroup | undefined, drawn: TabGroup | undefined): TabGroup[] => {
    // An older server's frame can put the first tab into a group the window made and holds as empty.
    const mainFillsIt = drawn !== undefined && main?.tabOrder.some((id) => !heldIds.has(id))
    if (heldGroupIds.has((main ?? drawn)!.id) && !mainFillsIt) {
      return drawn ? [drawn] : []
    }
    if (!touches(main) && !touches(drawn)) {
      return main ? [main] : []
    }
    const tabOrder = heldOrder(main, drawn, heldIds)
    // A group only main still has, left with no tab: the window closed or moved its last one.
    if (!drawn && tabOrder.length === 0) {
      return []
    }
    const base = (drawn ?? main)!
    const activeTabId =
      [shownTabId, drawn?.activeTabId, main?.activeTabId].find(
        (id) => id && tabOrder.includes(id)
      ) ??
      tabOrder[0] ??
      null
    return [{ ...base, tabOrder, activeTabId }]
  }
  return [
    ...built.flatMap((group) => reconcile(group, existingById.get(group.id))),
    ...existing
      .filter((group) => !builtIds.has(group.id) && (touches(group) || heldGroupIds.has(group.id)))
      .flatMap((group) => reconcile(undefined, group))
  ]
}

/** A chat's place the window reserves until its launch answers: in a group's order, with no row. */
function launchSlotIds(
  state: LayoutFrameStoreState,
  built: LayoutFrameSlices,
  key: string
): string[] {
  const rows = new Set(
    [...(state.unifiedTabsByWorktree[key] ?? []), ...(built.unifiedTabsByWorktree[key] ?? [])].map(
      idOf
    )
  )
  return (state.groupsByWorktree[key] ?? []).flatMap((group) =>
    group.tabOrder.filter(
      (id) => (id.startsWith(LAUNCH_SLOT_ID_PREFIX) || isAgentSessionSlotTabId(id)) && !rows.has(id)
    )
  )
}

const LAUNCH_SLOT_ID_PREFIX = structuredAgentSessionTabId('')

function entityIds(tabs: readonly Tab[], kind: (tab: Tab) => boolean): Set<string> {
  return new Set(tabs.filter(kind).map((tab) => tab.entityId))
}

/** `built` for `keys`, with every tab `held` names as `state` draws it. */
export function withHeldTabsAsDrawn(
  state: LayoutFrameStoreState,
  built: LayoutFrameSlices,
  keys: readonly string[],
  held: HeldDrawnTabs
): LayoutFrameSlices {
  let next = built
  for (const key of keys) {
    const keepsInMain = held.keepsInMainGroups
    const placement = keepsInMain
      ? heldTabsInMainGroups(
          {
            tabs: state.unifiedTabsByWorktree[key] ?? [],
            groups: state.groupsByWorktree[key] ?? [],
            tree: state.layoutByWorktree[key],
            activeGroupId: state.activeGroupIdByWorktree[key]
          },
          next.groupsByWorktree[key] ?? [],
          (tab) => keepsInMain(key, tab.id) || keepsInMain(key, tab.entityId)
        )
      : null
    // The window's tabs and groups with held tabs placed in main's groups.
    const drawnTabs = placement
      ? (state.unifiedTabsByWorktree[key] ?? []).map((tab) => {
          const groupId = placement.tabGroupIdById.get(tab.id)
          return groupId ? { ...tab, groupId } : tab
        })
      : state.unifiedTabsByWorktree[key]
    const drawnGroups = placement?.groups ?? state.groupsByWorktree[key] ?? []
    const isHeld = (tab: Tab): boolean =>
      held.isTabHeld(key, tab.id) || held.isTabHeld(key, tab.entityId)
    const heldTabs = [...(drawnTabs ?? []), ...(built.unifiedTabsByWorktree[key] ?? [])].filter(
      isHeld
    )
    const layoutHeld = held.isGroupLayoutHeld(key)
    const slots = launchSlotIds(state, built, key)
    const heldGroupIds = new Set(
      [...drawnGroups, ...(next.groupsByWorktree[key] ?? [])]
        .map((group) => group.id)
        .filter((id) => held.isTabHeld(key, id))
    )
    // The sole empty chooser belongs to this window, so a frame with no groups keeps it drawn.
    if (!next.groupsByWorktree[key]?.length && state.splitLandingGroupIds) {
      const landing = drawnGroups.find((group) =>
        isSplitLandingGroup(
          {
            groupsByWorktree: state.groupsByWorktree,
            splitLandingGroupIds: state.splitLandingGroupIds ?? {}
          },
          key,
          group
        )
      )
      if (landing) {
        heldGroupIds.add(landing.id)
      }
    }
    if (heldTabs.length === 0 && slots.length === 0 && !layoutHeld && heldGroupIds.size === 0) {
      continue
    }
    const heldIds = new Set([...heldTabs.map((tab) => tab.id), ...slots])
    const groups = heldGroups(
      drawnGroups,
      next.groupsByWorktree[key] ?? [],
      heldIds,
      placement?.shownTabId,
      heldGroupIds
    )
    const groupIds = (list: readonly TabGroup[]): string =>
      list
        .map((group) => group.id)
        .sort()
        .join('\0')
    const regrouped = groupIds(groups) !== groupIds(next.groupsByWorktree[key] ?? [])
    const overFrame =
      regrouped && !layoutHeld
        ? frameTreeWithHeldEmptyGroups(
            { groups: drawnGroups, tree: state.layoutByWorktree[key] },
            { groups: next.groupsByWorktree[key] ?? [], tree: next.layoutByWorktree[key] },
            groups
          )
        : null
    const layout = overFrame
      ? overFrame.tree
      : layoutHeld || regrouped
        ? (placement?.tree ?? drawnTree(state.layoutByWorktree[key], groups))
        : next.layoutByWorktree[key]
    const terminals = entityIds(heldTabs, (tab) => tab.contentType === 'terminal')
    const browsers = entityIds(heldTabs, (tab) => tab.contentType === 'browser')
    const files = entityIds(heldTabs, (tab) => isEditorTabContentType(tab.contentType))

    const terminalLayouts = { ...next.terminalLayoutsByTabId }
    for (const id of terminals) {
      if (id in state.terminalLayoutsByTabId) {
        terminalLayouts[id] = state.terminalLayoutsByTabId[id]!
      } else {
        delete terminalLayouts[id]
      }
    }
    // A browser tab or file the window closed brings back none of its pages or record.
    const drawnBrowsers = new Set((state.browserTabsByWorktree[key] ?? []).map((tab) => tab.id))
    const closedBrowsers = [...browsers].filter((id) => !drawnBrowsers.has(id))
    const closedPages = new Set(
      closedBrowsers.flatMap((id) => (next.browserPagesByWorkspace[id] ?? []).map((p) => p.id))
    )
    const drawnFiles = new Set(
      state.openFiles.filter((file) => file.worktreeId === key).map((file) => file.id)
    )
    const activeGroupIdByWorktree =
      heldGroupIds.size || !next.activeGroupIdByWorktree[key]
        ? withKey(next.activeGroupIdByWorktree, key, heldFocus(state, next, key, groups))
        : next.activeGroupIdByWorktree
    next = {
      ...next,
      unifiedTabsByWorktree: withKey(
        next.unifiedTabsByWorktree,
        key,
        asDrawn(drawnTabs, next.unifiedTabsByWorktree[key], heldIds, idOf)
      ),
      groupsByWorktree: withKey(next.groupsByWorktree, key, groups),
      layoutByWorktree: withKey(next.layoutByWorktree, key, layout),
      activeGroupIdByWorktree,
      tabsByWorktree: withKey(
        next.tabsByWorktree,
        key,
        asDrawn(state.tabsByWorktree[key], next.tabsByWorktree[key], terminals, idOf)
      ),
      terminalLayoutsByTabId: terminalLayouts,
      browserTabsByWorktree: withKey(
        next.browserTabsByWorktree,
        key,
        asDrawn(state.browserTabsByWorktree[key], next.browserTabsByWorktree[key], browsers, idOf)
      ),
      browserPagesByWorkspace: Object.fromEntries(
        Object.entries(next.browserPagesByWorkspace).filter(([id]) => !closedBrowsers.includes(id))
      ),
      remoteBrowserPageHandlesByPageId: annotateBrowserPageHandles(
        Object.fromEntries(
          Object.entries(next.remoteBrowserPageHandlesByPageId).filter(
            ([id]) => !closedPages.has(id)
          )
        ),
        closedPages,
        next.remoteBrowserPageHandlesByPageId
      ),
      openFiles: next.openFiles.filter(
        (file) => file.worktreeId !== key || !files.has(file.id) || drawnFiles.has(file.id)
      )
    }
  }
  return next
}

const idOf = (record: { id: string }): string => record.id

/** The window's tree without the leaves of groups no longer shown. */
function drawnTree(
  tree: TabGroupLayoutNode | undefined,
  groups: readonly TabGroup[]
): TabGroupLayoutNode | undefined {
  return tree && (pruneTabGroupLayoutForGroups(tree, new Set(groups.map(idOf))) ?? undefined)
}

/** While a group's create or close is held, or main names no focus, it stays as the window has it. */
function heldFocus(
  state: LayoutFrameStoreState,
  built: LayoutFrameSlices,
  key: string,
  groups: readonly TabGroup[]
): string | undefined {
  const shown = (id: string | undefined): boolean => groups.some((group) => group.id === id)
  const drawn = state.activeGroupIdByWorktree[key]
  const framed = built.activeGroupIdByWorktree[key]
  return shown(drawn) ? drawn : shown(framed) ? framed : groups[0]?.id
}

function withKey<T>(map: Record<string, T>, key: string, value: T | undefined): Record<string, T> {
  if (value === undefined) {
    const { [key]: _removed, ...rest } = map
    return rest
  }
  return { ...map, [key]: value }
}
