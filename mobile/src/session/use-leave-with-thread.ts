import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { usePathname } from 'expo-router'
import { announceThreadPutAside } from '../agents/threads/put-aside-notices'
import { useTellScreenBeneath } from '../agents/threads/put-aside-reach'
import type { useThreadWrites } from '../agents/threads/use-thread-writes'
import type { ThreadPutAsideNotice } from '../mobile-web-shell/bridge/page-lifecycle/bridge-thread-put-aside'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { keepMobileNativeChatDraftAfterClosing } from './native-chat/composer/drafts/mobile-native-chat-draft-persistence'
import type { MobileSessionGroups } from './mobile-session-groups'
import {
  catchUpIfStillHere,
  dropLeavingTabHold,
  holdLeavingTab,
  leavingTabScope,
  releaseLeavingTab
} from './tabs/leaving-tab-hold'

type Change = ReturnType<typeof useThreadWrites>['change']

export type LeaveWithThreadScope = Pick<
  MobileSessionGroups,
  'route' | 'markdownActions' | 'tabReconciliation'
>

/** A thread put away from its own screen takes the user back to where they opened it. */
export function useLeaveWithThread(
  { route, markdownActions, tabReconciliation }: LeaveWithThreadScope,
  tabId: string | undefined,
  change: Change
): { change: Change; leave: (put: Omit<ThreadPutAsideNotice, 'at'>) => boolean } {
  const executionHost = useWorkspaceExecutionHost()
  const pathname = usePathname()
  const tell = useTellScreenBeneath()
  const { hostId, worktreeId } = route
  const standalone = route.standalone === true
  const { forgetLastSessionTab } = tabReconciliation
  const held = useMemo(() => leavingTabScope(hostId, worktreeId), [hostId, worktreeId])
  const here = useRef<{ tabId: string | undefined; pathname: string } | null>(null)
  // Read as the answer comes, when a dictation or an edit may have started since.
  const actions = useRef(markdownActions)
  useLayoutEffect(() => {
    here.current = { tabId, pathname }
    actions.current = markdownActions
  }, [markdownActions, pathname, tabId])
  useEffect(
    () => () => {
      here.current = null
      dropLeavingTabHold(held)
    },
    [held]
  )
  // Where the user was as they asked, by thread; a computer can take seconds to answer.
  const asked = useRef(new Map<string, typeof here.current>())
  const changeHere: Change = useCallback(
    async (address, next) => {
      asked.current.set(address.id, here.current)
      if (tabId && next.action === 'done') {
        holdLeavingTab(held, tabId)
        keepMobileNativeChatDraftAfterClosing(hostId, worktreeId, tabId)
      }
      const outcome = await change(address, next)
      // Without a refusal the answer was lost, and the tab may have closed.
      const stillOpen = outcome.ok ? !outcome.result.closed : outcome.refusal !== null
      if (tabId && next.action === 'done' && stillOpen) {
        keepMobileNativeChatDraftAfterClosing(hostId, worktreeId, tabId, false)
      }
      if (!outcome.ok) {
        releaseLeavingTab(held, tabId)
      }
      return outcome
    },
    [change, held, hostId, tabId, worktreeId]
  )
  const leave = useCallback(
    (thread: Omit<ThreadPutAsideNotice, 'at'>) => {
      const from = asked.current.get(thread.id)
      asked.current.delete(thread.id)
      if (thread.closed && from?.tabId) {
        forgetLastSessionTab(from.tabId)
      }
      const put = { ...thread, executionHost, from: from?.pathname }
      if (here.current?.pathname !== from?.pathname) {
        // Already gone, or under another screen: that one says it, and nothing closes.
        releaseLeavingTab(held, from?.tabId)
        announceThreadPutAside(put)
        return true
      }
      const stays = here.current?.tabId !== from?.tabId || !actions.current.canLeaveSession()
      if (stays || !tell(put, standalone)) {
        releaseLeavingTab(held, from?.tabId)
        return false
      }
      actions.current.leaveSession()
      // The app can refuse, when another screen covers this one.
      catchUpIfStillHere(held)
      return true
    },
    [executionHost, forgetLastSessionTab, held, standalone, tell]
  )
  return { change: changeHere, leave }
}
