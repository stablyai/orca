import { arrayMove } from '@dnd-kit/sortable'
import type { HostScopedWorktreeKey } from '../../../../../../shared/worktree/host-qualified-identity'
import { validMessageTime } from '../../../../../../shared/agent-status/contracts/agent-message-time'

export const AUTO_CHAT_ORDER_KEY = 'orca.sidebar.chats.byMessage'
export const workspaceChatOrderKey = (workspace: HostScopedWorktreeKey): string =>
  `orca.sidebar.chats.order.${workspace}`

export function readChatPreference(key: string): string | null {
  return window.localStorage.getItem(key)
}

export function writeChatPreference(key: string, value: string): void {
  window.localStorage.setItem(key, value)
  window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }))
}

export function readManualChatOrder(raw: string | null): string[] {
  if (!raw) {
    return []
  }
  try {
    const saved: unknown = JSON.parse(raw)
    return Array.isArray(saved)
      ? [...new Set(saved.filter((id): id is string => typeof id === 'string'))]
      : []
  } catch {
    return []
  }
}

export function orderedWorkspaceChats(
  roots: readonly string[],
  manual: readonly string[],
  messageAt?: (id: string) => number | undefined
): readonly string[] {
  if (roots.length < 2 || (!messageAt && !manual.length)) {
    return roots
  }
  const ranks = new Map(manual.map((id, index) => [id, index]))
  const rank = (id: string) => ranks.get(id) ?? manual.length
  return [...roots].sort(
    (a, b) =>
      (messageAt
        ? (validMessageTime(messageAt(b)) ?? 0) - (validMessageTime(messageAt(a)) ?? 0)
        : 0) || rank(a) - rank(b)
  )
}

export function moveWorkspaceChat(
  key: string,
  visible: readonly string[],
  from: string,
  to: string
): number | undefined {
  const saved = readManualChatOrder(readChatPreference(key))
  const current = orderedWorkspaceChats(visible, saved)
  const source = current.indexOf(from)
  const target = current.indexOf(to)
  if (source === -1 || target === -1 || source === target) {
    return
  }
  const next = arrayMove([...current], source, target)
  // A sleeping or temporarily filtered chat keeps its slot until it returns.
  const present = new Set(visible)
  let index = 0
  const merged = saved.map((id) => (present.has(id) ? next[index++]! : id))
  writeChatPreference(key, JSON.stringify([...merged, ...next.slice(index)]))
  return target + 1
}
