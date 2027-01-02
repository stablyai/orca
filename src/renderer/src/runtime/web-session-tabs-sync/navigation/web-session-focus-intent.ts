// Status echoes also publish activeTabId and must not steal focus (#5435). Follow it only for matching client create/activate intent, retained per worktree until a matching snapshot arrives.

import {
  webSessionIntentOwnerKey,
  type WebSessionIntentOwner
} from '../identity/web-session-intent-owner'
import { toVisibleTabType } from '#shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '../../../store/types'

type WebSessionFocusIntent = {
  hostTabId: string
  leafId?: string
  expectedCurrentLocalTabId?: string | null
  /** With the tab: the intent yields if the viewer picked another pane in it meanwhile. */
  expectedCurrentLocalLeafId?: string | null
  /** When the intent was recorded (main-owned frame path), used to expire stale intents. */
  recordedAt?: number
  /** Optional deadline after which an unfulfilled reveal intent is dropped instead of switching tabs late. */
  expiresAt?: number
}

const MAX_WEB_SESSION_FOCUS_INTENTS = 512

const pendingFocusByOwnerAndWorktree = new Map<string, WebSessionFocusIntent>()

type WebSessionVisibleTabState = Pick<
  AppState,
  | 'activeBrowserTabIdByWorktree'
  | 'activeFileIdByWorktree'
  | 'activeGroupIdByWorktree'
  | 'activeTabIdByWorktree'
  | 'activeTabType'
  | 'activeTabTypeByWorktree'
  | 'activeWorktreeId'
  | 'groupsByWorktree'
  | 'unifiedTabsByWorktree'
>

export function resolveWebSessionVisibleTabId(
  state: WebSessionVisibleTabState,
  worktreeId: string,
  tabs = state.unifiedTabsByWorktree?.[worktreeId] ?? []
): string | null {
  // Coarse active type/entity addresses cannot distinguish editor-family kinds; groups identify the visible tab.
  const groups = state.groupsByWorktree?.[worktreeId] ?? []
  if (groups.length > 0) {
    const activeGroupId = state.activeGroupIdByWorktree?.[worktreeId] ?? null
    const activeGroup =
      (activeGroupId ? groups.find((group) => group.id === activeGroupId) : null) ?? groups[0]
    // Why: authoritative that nothing is visible too — never resolve into an unfocused group.
    if (activeGroup?.activeTabId == null) {
      return null
    }
    const activeTabId = activeGroup.activeTabId
    const direct = tabs.find((tab) => tab.id === activeTabId && tab.groupId === activeGroup.id)
    if (direct) {
      return direct.id
    }
    // Rekeys replace local tab IDs; follow entity within the group to avoid losing focus or jumping panes.
    const previous = (state.unifiedTabsByWorktree?.[worktreeId] ?? []).find(
      (tab) => tab.id === activeTabId
    )
    if (!previous) {
      return null
    }
    const previousType = toVisibleTabType(previous.contentType)
    return (
      tabs.find(
        (tab) =>
          tab.groupId === activeGroup.id &&
          tab.entityId === previous.entityId &&
          toVisibleTabType(tab.contentType) === previousType
      )?.id ?? null
    )
  }

  // Why: no group records at all (fresh slice, or first remote reconcile before groups exist).
  const currentType =
    state.activeTabTypeByWorktree?.[worktreeId] ??
    (state.activeWorktreeId === worktreeId ? state.activeTabType : null)
  if (currentType === 'terminal') {
    const tabId = state.activeTabIdByWorktree?.[worktreeId]
    return tabId && tabs.some((tab) => tab.id === tabId) ? tabId : null
  }
  // Structured chat lacks a per-worktree active-entity map; the lookup below would miss its sole tab.
  if (currentType === 'agent-session') {
    return tabs.find((tab) => tab.contentType === 'agent-session')?.id ?? null
  }
  const entityId =
    currentType === 'browser'
      ? state.activeBrowserTabIdByWorktree?.[worktreeId]
      : currentType === 'editor'
        ? state.activeFileIdByWorktree?.[worktreeId]
        : null
  return (
    tabs.find(
      (tab) => toVisibleTabType(tab.contentType) === currentType && tab.entityId === entityId
    )?.id ?? null
  )
}

export function resolveWebSessionSiblingVisibleTabId(
  state: WebSessionVisibleTabState,
  worktreeId: string,
  tabs = state.unifiedTabsByWorktree?.[worktreeId] ?? []
): string | null {
  const activeGroupId = state.activeGroupIdByWorktree?.[worktreeId] ?? null
  const preferredType =
    state.activeTabTypeByWorktree?.[worktreeId] ??
    (state.activeWorktreeId === worktreeId ? state.activeTabType : null)
  const tabById = new Map(tabs.map((tab) => [tab.id, tab]))
  let fallback: string | null = null
  for (const group of state.groupsByWorktree?.[worktreeId] ?? []) {
    if (group.id === activeGroupId || group.activeTabId == null) {
      continue
    }
    const tab = tabById.get(group.activeTabId)
    if (!tab || tab.groupId !== group.id) {
      continue
    }
    if (preferredType && toVisibleTabType(tab.contentType) === preferredType) {
      return tab.id
    }
    fallback ??= tab.id
  }
  return fallback
}

function focusIntentPartitionKey(owner: WebSessionIntentOwner, worktreeId: string): string {
  return `${webSessionIntentOwnerKey(owner)}\0${worktreeId}`
}

export function recordWebSessionFocusIntent(
  owner: WebSessionIntentOwner,
  worktreeId: string,
  hostTabId: string,
  leafId?: string,
  expectedCurrentLocalTabId?: string | null,
  expectedCurrentLocalLeafId?: string | null,
  expiresAt?: number
): () => void {
  const trimmed = hostTabId.trim()
  if (!worktreeId || !trimmed) {
    return () => {}
  }
  const trimmedLeafId = leafId?.trim()
  const key = focusIntentPartitionKey(owner, worktreeId)
  const entry: WebSessionFocusIntent = {
    hostTabId: trimmed,
    ...(trimmedLeafId ? { leafId: trimmedLeafId } : {}),
    ...(expectedCurrentLocalTabId !== undefined ? { expectedCurrentLocalTabId } : {}),
    ...(expectedCurrentLocalLeafId !== undefined ? { expectedCurrentLocalLeafId } : {}),
    recordedAt: Date.now(),
    ...(expiresAt !== undefined ? { expiresAt } : {})
  }
  pendingFocusByOwnerAndWorktree.delete(key)
  pendingFocusByOwnerAndWorktree.set(key, entry)
  while (pendingFocusByOwnerAndWorktree.size > MAX_WEB_SESSION_FOCUS_INTENTS) {
    const oldest = pendingFocusByOwnerAndWorktree.keys().next()
    if (oldest.done || oldest.value === key) {
      break
    }
    pendingFocusByOwnerAndWorktree.delete(oldest.value)
  }
  return () => {
    if (pendingFocusByOwnerAndWorktree.get(key) === entry) {
      pendingFocusByOwnerAndWorktree.delete(key)
    }
  }
}

export function peekWebSessionFocusIntent(
  owner: WebSessionIntentOwner,
  worktreeId: string,
  now = Date.now()
): WebSessionFocusIntent | null {
  const key = focusIntentPartitionKey(owner, worktreeId)
  const intent = pendingFocusByOwnerAndWorktree.get(key)
  if (!intent) {
    return null
  }
  if (intent.expiresAt !== undefined && now >= intent.expiresAt) {
    pendingFocusByOwnerAndWorktree.delete(key)
    return null
  }
  return intent
}

export function clearWebSessionFocusIntent(owner: WebSessionIntentOwner, worktreeId: string): void {
  pendingFocusByOwnerAndWorktree.delete(focusIntentPartitionKey(owner, worktreeId))
}

export function clearWebSessionFocusIntentIfMatches(
  owner: WebSessionIntentOwner,
  worktreeId: string,
  hostTabId: string,
  leafId?: string
): void {
  const key = focusIntentPartitionKey(owner, worktreeId)
  const intent = pendingFocusByOwnerAndWorktree.get(key)
  if (intent?.hostTabId === hostTabId && (leafId === undefined || intent.leafId === leafId)) {
    pendingFocusByOwnerAndWorktree.delete(key)
  }
}

export function clearWebSessionFocusIntentsForOwner(owner: WebSessionIntentOwner): void {
  const prefix = `${webSessionIntentOwnerKey(owner)}\0`
  for (const key of pendingFocusByOwnerAndWorktree.keys()) {
    if (key.startsWith(prefix)) {
      pendingFocusByOwnerAndWorktree.delete(key)
    }
  }
}

export function resetWebSessionFocusIntentForTests(): void {
  pendingFocusByOwnerAndWorktree.clear()
}
