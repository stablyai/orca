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
    const scan = (row: SidebarThread) => {
      const chat = chatOf(row)
      const t = chat && row.saved && structuredAgentSessionTargetForHost(row.saved.host)
      return (
        chat &&
        (chats.add(chat),
        t && (t.kind === 'local' ? (hasLocal = true) : remotes.add(t.environmentId)))
      )
    }
    ;[closed.threads, closed.doneThreads].forEach((l) => l.forEach(scan))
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
    const releases = [
      ...(closedChats.hasLocal ? [{ kind: 'local' as const }] : []),
      ...(connected ? connected.split('\n').map(env) : [])
    ].map((t) => getStructuredAgentSessionStatusFeed(t).activate())
    return releases.length ? () => releases.forEach((r) => r()) : undefined
  }, [closedChats.hasLocal, connected])
  const subscribe = useCallback(
    (wake: () => void) =>
      movedChats.subscribeMovedChats((m) => {
        const rows = closedChats.chats.size ? [] : [...closed.threads, ...closed.doneThreads]
        const hit = (c: string) =>
          listed(chatPaneKey(c)) || closedChats.chats.has(c) || rows.some((r) => chatOf(r) === c)
        return m.some(hit) && wake()
      }),
    [listed, closedChats.chats, closed]
  )
  const { installations, computerOf } = useSyncExternalStore(subscribe, movedChats.readMovedChats)
  const watchLocal =
    installations.length > 0 &&
    [closed.threads, closed.doneThreads].some((l) => l.some((r) => r.saved?.host === 'local'))
  const feed = getStructuredAgentSessionStatusFeed
  useEffect(() => (watchLocal ? feed({ kind: 'local' }).activate() : undefined), [feed, watchLocal])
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
    const gone = unpaired ? new Set(unpaired.split(' ')) : null
    const keep = (rows: SidebarThread[]) => {
      const k = rows.filter((r) => !computerOf(chatOf(r)) || gone?.has(computerOf(chatOf(r))!))
      return k.length === rows.length ? rows : k
    }
    return {
      threads: keep(threads),
      doneThreads: keep(doneThreads),
      closed: { ...closed, threads: keep(closed.threads), doneThreads: keep(closed.doneThreads) }
    }
  }, [installations, computerOf, unpaired, threads, doneThreads, closed])
  return lists ? { ...history, ...lists } : history
}
