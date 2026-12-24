import { useEffect, useMemo, useState } from 'react'
import type { ProviderAppChat } from '../../../../../../shared/ai-vault/contracts/provider-app-chat-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  groupProviderAppChatsByRepo,
  withProviderAppChatRows,
  type ProviderAppChatEntry
} from '../../../../../../shared/sidebar-list/provider-app-chat-rows'
import type { Row } from '../../../../../../shared/sidebar-list/row-types'
import type { SectionRowsArgs } from './sidebar-list-model'

const NO_CHATS: readonly ProviderAppChat[] = []
const NO_ENTRIES: ReadonlyMap<string, readonly ProviderAppChatEntry[]> = new Map()

function sameChats(a: readonly ProviderAppChat[], b: readonly ProviderAppChat[]): boolean {
  return a.length === b.length && JSON.stringify(a) === JSON.stringify(b)
}

/** The Claude and Codex apps' own chat lists, filed under projects; re-read whenever Orca regains focus. */
export function useProviderAppChatsByRepo(
  repos: readonly Repo[],
  defaultHostId: ExecutionHostId,
  enabled: boolean
): ReadonlyMap<string, readonly ProviderAppChatEntry[]> {
  const [chats, setChats] = useState<readonly ProviderAppChat[]>(NO_CHATS)
  useEffect(() => {
    if (!enabled) {
      return
    }
    let disposed = false
    // Overlapping focus refreshes can answer out of order; only the newest one may write.
    let latestRequest = 0
    const load = (): void => {
      if (document.visibilityState !== 'visible') {
        return
      }
      latestRequest += 1
      const request = latestRequest
      void window.api.aiVault
        .listProviderAppChats?.()
        .then((list) => {
          if (!disposed && request === latestRequest) {
            setChats((current) => (sameChats(current, list.chats) ? current : list.chats))
          }
        })
        .catch(() => {})
    }
    load()
    const unsubscribeWindowFocus = window.api.aiVault.onWindowFocused?.(load)
    document.addEventListener('visibilitychange', load)
    return () => {
      disposed = true
      unsubscribeWindowFocus?.()
      document.removeEventListener('visibilitychange', load)
    }
  }, [enabled])
  return useMemo(
    () =>
      enabled && chats.length > 0
        ? groupProviderAppChatsByRepo(chats, repos, defaultHostId)
        : NO_ENTRIES,
    [chats, defaultHostId, enabled, repos]
  )
}

/** The plan's rows for this collapse state, with each expanded project's app chats after its workspaces. */
export function useRowsWithAppChats(
  rowPlan: { render: (collapsedGroups: Set<string>) => Row[] },
  collapsedGroups: Set<string>,
  args: Pick<SectionRowsArgs, 'repos' | 'defaultHostId' | 'groupBy'>
): Row[] {
  const appChatsByRepo = useProviderAppChatsByRepo(
    args.repos,
    args.defaultHostId,
    args.groupBy === 'repo'
  )
  return useMemo(
    () => withProviderAppChatRows(rowPlan.render(collapsedGroups), appChatsByRepo, collapsedGroups),
    [rowPlan, collapsedGroups, appChatsByRepo]
  )
}
