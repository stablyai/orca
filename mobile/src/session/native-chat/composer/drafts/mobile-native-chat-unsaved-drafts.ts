import { createListenerSet } from '../../../../../../src/shared/collections/listener-set'
import { resolveMovedTab } from './mobile-native-chat-persisted-draft-tracker'

const unsavedByWorkspace = new Map<string, Set<string>>()
const listeners = createListenerSet()

export const subscribeMobileNativeChatUnsavedDrafts = listeners.subscribe

export function rekeyTabIds(
  movedTabs: ReadonlyMap<string, string>,
  tabIds: ReadonlySet<string>
): Set<string> {
  if (movedTabs.size === 0 || tabIds.size === 0) {
    return new Set(tabIds)
  }
  const rekeyed = new Set<string>()
  for (const tabId of tabIds) {
    rekeyed.add(resolveMovedTab(movedTabs, tabId).target)
  }
  return rekeyed
}

function setsEqual(a: ReadonlySet<string> | undefined, b: ReadonlySet<string>): boolean {
  if ((a?.size ?? 0) !== b.size) {
    return false
  }
  if (!a) {
    return true
  }
  for (const item of b) {
    if (!a.has(item)) {
      return false
    }
  }
  return true
}

function workspaceKeyOf(hostId: string, worktreeId: string): string {
  return `${hostId}\0${worktreeId}`
}

export function addWorkspaceUnsavedDrafts(
  hostId: string,
  worktreeId: string,
  added: ReadonlySet<string>
): void {
  if (added.size === 0) {
    return
  }
  const key = workspaceKeyOf(hostId, worktreeId)
  const existing = unsavedByWorkspace.get(key)
  let changed = false
  const next = new Set(existing)
  for (const tabId of added) {
    if (!next.has(tabId)) {
      next.add(tabId)
      changed = true
    }
  }
  if (changed) {
    unsavedByWorkspace.set(key, next)
    listeners.notify()
  }
}

export function setWorkspaceUnsavedDrafts(
  hostId: string,
  worktreeId: string,
  next: ReadonlySet<string>
): void {
  const key = workspaceKeyOf(hostId, worktreeId)
  if (setsEqual(unsavedByWorkspace.get(key), next)) {
    return
  }
  if (next.size === 0) {
    unsavedByWorkspace.delete(key)
  } else {
    unsavedByWorkspace.set(key, new Set(next))
  }
  listeners.notify()
}

export function rekeyWorkspaceUnsavedDrafts(
  hostId: string,
  worktreeId: string,
  movedTabs: ReadonlyMap<string, string>
): void {
  const existing = unsavedByWorkspace.get(workspaceKeyOf(hostId, worktreeId))
  if (existing && existing.size > 0) {
    setWorkspaceUnsavedDrafts(hostId, worktreeId, rekeyTabIds(movedTabs, existing))
  }
}

export function retainWorkspaceUnsavedDrafts(
  hostId: string,
  worktreeId: string,
  retained: ReadonlySet<string>
): void {
  const existing = unsavedByWorkspace.get(workspaceKeyOf(hostId, worktreeId))
  if (!existing || existing.size === 0) {
    return
  }
  const next = new Set<string>()
  for (const tabId of existing) {
    if (retained.has(tabId)) {
      next.add(tabId)
    }
  }
  setWorkspaceUnsavedDrafts(hostId, worktreeId, next)
}

export function clearWorkspaceUnsavedDraft(
  hostId: string,
  worktreeId: string,
  tabId: string
): void {
  const key = workspaceKeyOf(hostId, worktreeId)
  const existing = unsavedByWorkspace.get(key)
  if (existing?.delete(tabId)) {
    if (existing.size === 0) {
      unsavedByWorkspace.delete(key)
    }
    listeners.notify()
  }
}

/** True when this tab's current draft did not fit in storage on the last save. */
export function isMobileNativeChatDraftUnsaved(scope: string | null | undefined): boolean {
  if (!scope) {
    return false
  }
  const [hostId, worktreeId, tabId, ...rest] = scope.split('\0')
  if (!hostId || !worktreeId || !tabId || rest.length !== 0) {
    return false
  }
  return unsavedByWorkspace.get(workspaceKeyOf(hostId, worktreeId))?.has(tabId) ?? false
}
