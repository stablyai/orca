import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
export type ChatTabTarget = { worktreeId: string; groupId: string }
type LinkedChat = {
  owner: ExecutionHostId
  source: string
  id: string
  session: string
}

// Keep the original runtime's conversation out of the destination workspace's
// session inventory. The layout stores only an opaque, independently movable view.
export const linkedChatPrefix = 'chat-view:'
export function isLinkedChat(tab: Pick<Tab, 'contentType' | 'entityId'>) {
  return tab.contentType === 'room' && tab.entityId.startsWith(linkedChatPrefix)
}
export type ChatReference = LinkedChat & {
  destination: string
  destinationHost: ExecutionHostId
}
export function readLinkedChat(tab: Tab): LinkedChat | null {
  if (!isLinkedChat(tab)) {
    return null
  }
  try {
    return decodeLinkedChat(tab, localStorage.getItem(tab.entityId))
  } catch {
    return null
  }
}
export function decodeLinkedChat(tab: Tab, raw: string | null): LinkedChat | null {
  if (
    !isLinkedChat(tab) ||
    !raw ||
    !tab.executionHostId ||
    tab.entityId !== linkedChatPrefix + tab.id
  ) {
    return null
  }
  try {
    const ref: ChatReference | null = JSON.parse(raw)
    if (
      !ref ||
      ref.destination !== tab.worktreeId ||
      ref.destinationHost !== tab.executionHostId ||
      typeof ref.source !== 'string' ||
      typeof ref.id !== 'string' ||
      typeof ref.session !== 'string' ||
      typeof ref.owner !== 'string' ||
      parseExecutionHostId(ref.owner)?.id !== ref.owner ||
      !ref.source ||
      ref.source === ref.destination ||
      !ref.id ||
      !ref.session
    ) {
      return null
    }
    return {
      owner: ref.owner,
      source: ref.source,
      id: ref.id,
      session: ref.session
    }
  } catch {
    return null
  }
}

export function forgetLinkedChat(tab: Tab): void {
  if (!isLinkedChat(tab) || tab.entityId !== linkedChatPrefix + tab.id) {
    return
  }
  try {
    localStorage.removeItem(tab.entityId)
  } catch {
    // A disabled storage backend must not block closing a view.
  }
}
