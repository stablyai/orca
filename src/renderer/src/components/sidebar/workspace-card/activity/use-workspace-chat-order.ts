import { useCallback, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { agentMessageTime } from '../../../../../../shared/agent-status/contracts/agent-message-time'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { AgentStatusProjection } from '@/store/slices/agent-status/projection/agent-status-projection'
import { useAgentPresentation } from './useWorktreeAgentRows'
import {
  AUTO_CHAT_ORDER_KEY,
  orderedWorkspaceChats,
  readChatPreference,
  readManualChatOrder,
  workspaceChatOrderKey
} from './workspace-chat-order'

function useChatPreference(key: string): string | null {
  const subscribe = useCallback(
    (notify: () => void) => {
      const changed = (event: StorageEvent) => {
        if (event.key === key || event.key === null) {
          notify()
        }
      }
      window.addEventListener('storage', changed)
      return () => window.removeEventListener('storage', changed)
    },
    [key]
  )
  return useSyncExternalStore(
    subscribe,
    () => readChatPreference(key),
    () => null
  )
}

export function useAutomaticChatOrder(): boolean {
  return useChatPreference(AUTO_CHAT_ORDER_KEY) === 'true'
}

function createDisplayedChatOrder() {
  let current: { orderKey: string; ids: readonly string[] } | undefined
  return {
    read: (orderKey: string) => (current?.orderKey === orderKey ? current.ids : undefined),
    commit: (orderKey: string, ids: readonly string[]) => {
      current = { orderKey, ids }
    }
  }
}

export function useWorkspaceChatOrder(
  worktreeId: string,
  hostId: ExecutionHostId | undefined,
  roots: readonly string[]
) {
  const orderKey = workspaceChatOrderKey(composeWorktreeHostIdentity(hostId ?? 'local', worktreeId))
  const automatic = useAutomaticChatOrder()
  const raw = useChatPreference(orderKey)
  const manual = useMemo(() => readManualChatOrder(raw), [raw])
  const [displayed] = useState(createDisplayedChatOrder)
  const select = useMemo(
    () => createChatOrderSelector(roots, manual, automatic, () => displayed.read(orderKey)),
    [roots, manual, automatic, displayed, orderKey]
  )
  const ordered = useAgentPresentation(`list\0${worktreeId}`, select, automatic && roots.length > 1)
  useLayoutEffect(() => {
    displayed.commit(orderKey, ordered)
  }, [displayed, orderKey, ordered])
  return { automatic, orderKey, ordered }
}

function createChatOrderSelector(
  roots: readonly string[],
  manual: readonly string[],
  automatic: boolean,
  readDisplayedOrder: () => readonly string[] | undefined
): (projection: AgentStatusProjection) => readonly string[] {
  if (!automatic || roots.length < 2) {
    const ordered = orderedWorkspaceChats(roots, manual)
    return () => ordered
  }
  const times = new Map<string, number | undefined>()
  let previous = roots
  return (projection) => {
    let changed = times.size === 0
    for (const id of roots) {
      const time = agentMessageTime(projection.row(id)?.entry)
      if (times.get(id) !== time) {
        changed = true
      }
      times.set(id, time)
    }
    if (changed) {
      // Status updates can reorder the roots even when their message clocks tie.
      const displayed = readDisplayedOrder()
      const remaining = new Set(roots)
      const stableRoots = displayed
        ? [...displayed.filter((id) => remaining.delete(id)), ...remaining]
        : roots
      const next = orderedWorkspaceChats(stableRoots, manual, (id) => times.get(id))
      if (!next.every((id, index) => id === previous[index])) {
        previous = next
      }
    }
    return previous
  }
}
