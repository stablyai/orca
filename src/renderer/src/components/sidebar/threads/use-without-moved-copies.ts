import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  COMPUTER_FIELDS,
  environmentOfComputer,
  readMovedChats,
  subscribeMovedChats
} from '@/runtime/native-chat/status/moved-chats'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { chatPaneKey, chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { useThreadHistory } from './thread-history'
import type { SidebarThread } from './thread-record'

const chatOf = ({ saved, paneKey }: SidebarThread) =>
  saved?.chat ?? chatPaneKeySessionId(paneKey) ?? ''

/** A moved chat keeps one row, on the computer it went to. The copy it left shows only once that
 *  computer is not paired here; deleting the chat there must not bring the copy back. */
export function useWithoutMovedCopies(history: ReturnType<typeof useThreadHistory>) {
  const { threads, doneThreads, closed, listed } = history
  const closedChats = useMemo(() => {
    const chats = new Set<string>()
    let hasLocal = false
    const remotes = new Set<string>()
    for (const row of [...closed.threads, ...closed.doneThreads]) {
      const chat = chatOf(row)
      if (!chat) {
        continue
      }
      chats.add(chat)
      const target = row.saved && structuredAgentSessionTargetForHost(row.saved.host)
      if (target?.kind === 'local') {
        hasLocal = true
      } else if (target?.kind === 'environment') {
        remotes.add(target.environmentId)
      }
    }
    return { chats, hasLocal, remotes: [...remotes].sort() }
  }, [closed.threads, closed.doneThreads])
  const connectedRemotes = useAppStoreFieldsWhen(
    closedChats.remotes.length > 0,
    ['runtimeStatusByEnvironmentId'],
    (state) =>
      closedChats.remotes
        .filter(
          (id) =>
            runtimeHostConnectionStateForEntry(state.runtimeStatusByEnvironmentId.get(id)) ===
            'connected'
        )
        .join('\n'),
    ''
  )
  // Keep one host-level status feed active for hosts with closed chats even with zero open tabs on them.
  useEffect(() => {
    const targets: RuntimeClientTarget[] = [
      ...(closedChats.hasLocal ? [{ kind: 'local' as const }] : []),
      ...(connectedRemotes
        ? connectedRemotes
            .split('\n')
            .map((environmentId) => ({ kind: 'environment' as const, environmentId }))
        : [])
    ]
    const releases = targets.map((target) => getStructuredAgentSessionStatusFeed(target).activate())
    return () => releases.forEach((release) => release())
  }, [closedChats.hasLocal, connectedRemotes])
  const subscribe = useCallback(
    (wake: () => void) =>
      subscribeMovedChats((moved) => {
        if (moved.some((chat) => listed(chatPaneKey(chat)) || closedChats.chats.has(chat))) {
          wake()
        }
      }),
    [listed, closedChats.chats]
  )
  const { installations, computerOf } = useSyncExternalStore(subscribe, readMovedChats)
  const unpaired = useAppStoreFieldsWhen(
    installations.length > 0,
    COMPUTER_FIELDS,
    (state) => installations.filter((id) => environmentOfComputer(state, id) === null).join(' '),
    ''
  )
  const lists = useMemo(() => {
    if (installations.length === 0) {
      return null
    }
    const keep = (rows: SidebarThread[]) => {
      const kept = rows.filter((row) => {
        const computer = computerOf(chatOf(row))
        return !computer || unpaired.includes(computer)
      })
      return kept.length === rows.length ? rows : kept
    }
    return {
      threads: keep(threads),
      doneThreads: keep(doneThreads),
      closed: { ...closed, threads: keep(closed.threads), doneThreads: keep(closed.doneThreads) }
    }
  }, [installations, computerOf, unpaired, threads, doneThreads, closed])
  return lists ? { ...history, ...lists } : history
}
