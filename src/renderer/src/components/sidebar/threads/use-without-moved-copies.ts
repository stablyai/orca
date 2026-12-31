import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { runtimeHostConnectionStateForEntry as hostState } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import * as movedChats from '@/runtime/native-chat/status/moved-chats'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { chatPaneKey, chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { useThreadHistory } from './thread-history'
import type { SidebarThread } from './thread-record'

const chatOf = ({ saved, paneKey }: SidebarThread) =>
  saved?.chat ?? chatPaneKeySessionId(paneKey) ?? ''
const EMPTY = { chats: new Set<string>(), hasLocal: false, remotes: [] satisfies string[] }
export function useWithoutMovedCopies(history: ReturnType<typeof useThreadHistory>) {
  const { threads, doneThreads, closed, listed } = history
  const hasPaired = useAppStoreFieldsWhen(
    closed.threads.length + closed.doneThreads.length > 0,
    ['runtimeEnvironments'],
    (s) => s.runtimeEnvironments.length > 0,
    false
  )
  const closedChats = useMemo(() => {
    if (!hasPaired) {
      return EMPTY
    }
    const [chats, remotes] = [new Set<string>(), new Set<string>()]
    let hasLocal = false
    for (const list of [closed.threads, closed.doneThreads]) {
      for (const row of list) {
        const chat = chatOf(row)
        const t = chat && row.saved && structuredAgentSessionTargetForHost(row.saved.host)
        if (chat) {
          chats.add(chat)
        }
        if (t && t.kind === 'local') {
          hasLocal = true
        } else if (t) {
          remotes.add(t.environmentId)
        }
      }
    }
    return { chats, hasLocal, remotes: [...remotes].sort() }
  }, [hasPaired, closed.threads, closed.doneThreads])
  const connected = useAppStoreFieldsWhen(
    closedChats.remotes.length > 0,
    ['runtimeStatusByEnvironmentId'],
    ({ runtimeStatusByEnvironmentId: m }) =>
      closedChats.remotes.filter((id) => hostState(m.get(id)) === 'connected').join('\n'),
    ''
  )
  useEffect(() => {
    const env = (environmentId: string) => ({ kind: 'environment' as const, environmentId })
    const targets = [
      ...(closedChats.hasLocal ? [{ kind: 'local' as const }] : []),
      ...(connected ? connected.split('\n').map(env) : [])
    ]
    const releases = targets.map((t) => getStructuredAgentSessionStatusFeed(t).activate())
    return releases.length ? () => releases.forEach((r) => r()) : undefined
  }, [closedChats.hasLocal, connected])
  const subscribe = useCallback(
    (wake: () => void) =>
      movedChats.subscribeMovedChats((m) =>
        m.some((c) => listed(chatPaneKey(c)) || closedChats.chats.has(c)) ? wake() : undefined
      ),
    [listed, closedChats.chats]
  )
  const { installations, computerOf } = useSyncExternalStore(subscribe, movedChats.readMovedChats)
  const unpaired = useAppStoreFieldsWhen(
    installations.length > 0,
    movedChats.COMPUTER_FIELDS,
    (s) => installations.filter((id) => movedChats.environmentOfComputer(s, id) === null).join(' '),
    ''
  )
  const lists = useMemo(() => {
    if (!installations.length) {
      return null
    }
    const keep = (rows: SidebarThread[]) => {
      const kept = rows.filter(
        (r) => !computerOf(chatOf(r)) || unpaired.includes(computerOf(chatOf(r))!)
      )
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
